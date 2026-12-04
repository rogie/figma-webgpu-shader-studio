import { isSupabaseConfigured } from "../lib/supabase.js";
import {
  buildChatRequest,
  chatStreamCompletionEvent,
  createChatSseParser,
} from "../lib/chatPayload.js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const OPENAI_STREAM_PATH = "/api/chat/openai";
const RESPONSE_IDLE_TIMEOUT_MS = 60_000;
const OPENAI_REASONING_IDLE_TIMEOUT_MS = 15 * 60_000;

export function chatStreamUrl(provider) {
  // Static hosts without the Pages function use the existing Supabase backend.
  if (provider === "openai" && import.meta.env.BASE_URL === "/" &&
      import.meta.env.VITE_OPENAI_CHAT_TRANSPORT !== "supabase") return OPENAI_STREAM_PATH;
  return isSupabaseConfigured ? `${supabaseUrl}/functions/v1/chat` : null;
}

export async function listAvailableProviderModels(
  provider,
  apiKey,
  { signal } = {}
) {
  if (!isSupabaseConfigured || !apiKey?.trim()) return [];

  const response = await fetch(`${supabaseUrl}/functions/v1/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: publishableKey,
      Authorization: `Bearer ${publishableKey}`,
      "x-user-api-key": apiKey.trim(),
    },
    body: JSON.stringify({ action: "list-models", provider }),
    signal,
  });

  if (!response.ok) {
    let message = `${provider} model discovery failed (${response.status})`;
    try {
      const json = await response.json();
      if (typeof json?.error === "string") message = json.error;
      else if (json?.error?.message) message = String(json.error.message);
    } catch {
      // Keep the status-based message.
    }
    throw new Error(message);
  }

  const payload = await response.json();
  return Array.isArray(payload?.models) ? payload.models : [];
}

/**
 * Stream OpenAI chat through Pages and the other providers through Supabase.
 * Yields { type: "status"|"delta"|"done"|"error", phase?, text?, message? }.
 *
 * @param {object} options
 * @param {string} options.provider
 * @param {string} options.model
 * @param {string} options.apiKey
 * @param {Array<{role: string, content: string, attachments?: object[]}>} options.messages
 * @param {string} options.source
 * @param {string} options.kind
 * @param {string} options.fileName
 * @param {{ isAnimated?: boolean, usesMouse?: boolean }} [options.features]
 * @param {string} [options.compileError]
 * @param {string} [options.skills]
 * @param {"agent"|"plan"} [options.mode]
 * @param {string} [options.reasoningEffort]
 * @param {AbortSignal} [options.signal]
 */
export async function* streamChat({
  provider,
  model,
  apiKey,
  messages,
  source,
  kind,
  fileName,
  features,
  skills,
  mode,
  reasoningEffort,
  compileError,
  signal,
}) {
  const url = chatStreamUrl(provider);
  if (!url) {
    yield {
      type: "error",
      message: "Supabase is not configured. Set VITE_SUPABASE_URL and publishable key.",
    };
    return;
  }
  if (!apiKey?.trim()) {
    yield {
      type: "error",
      message: "Add your API key in Settings before chatting.",
    };
    return;
  }

  const usePages = url === OPENAI_STREAM_PATH;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(!usePages && { apikey: publishableKey, Authorization: `Bearer ${publishableKey}` }),
      "x-user-api-key": apiKey.trim(),
    },
    ...(usePages && { redirect: "error" }),
    body: JSON.stringify(buildChatRequest({
      provider,
      model,
      messages,
      source,
      kind,
      fileName,
      features,
      skills,
      mode,
      reasoningEffort,
      compileError,
    })),
    signal,
  });

  if (!response.ok) {
    let message = `Chat request failed (${response.status})`;
    try {
      const json = await response.json();
      if (typeof json?.error === "string") message = json.error;
      else if (json?.error?.message) message = String(json.error.message);
      else if (json?.message) message = String(json.message);
      else if (json) message = JSON.stringify(json);
    } catch {
      try {
        const text = await response.text();
        if (text) message = text;
      } catch {
        // keep default
      }
    }
    yield { type: "error", message };
    return;
  }

  if (!response.body) {
    yield { type: "error", message: "No response body from chat proxy." };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createChatSseParser();
  let lastOutputAt = Date.now();
  let receivedOutput = false;
  let awaitingOpenAIText = usePages;
  let sawDone = false;
  let sawError = false;

  while (true) {
    const idleMs = awaitingOpenAIText ? OPENAI_REASONING_IDLE_TIMEOUT_MS : RESPONSE_IDLE_TIMEOUT_MS;
    const remainingOutputMs = idleMs - (Date.now() - lastOutputAt);
    let result = { timedOut: true };
    if (remainingOutputMs > 0) {
      let timeoutId;
      try {
        result = await Promise.race([
          reader.read(),
          new Promise((resolve) => {
            timeoutId = window.setTimeout(
              () => resolve({ timedOut: true }),
              remainingOutputMs
            );
          }),
        ]);
      } finally {
        window.clearTimeout(timeoutId);
      }
    }
    if (result.timedOut) {
      await reader.cancel();
      const idleSeconds = idleMs / 1000;
      yield {
        type: "error",
        message: awaitingOpenAIText
          ? "OpenAI spent 15 minutes thinking without returning text. Try again or choose a lower reasoning effort."
          : receivedOutput
          ? `The model stopped producing output for ${idleSeconds} seconds. The partial reply was preserved; try again.`
          : `The model did not start responding within ${idleSeconds} seconds. Try again or choose a faster model.`,
      };
      return;
    }
    const { done, value } = result;
    const events = done
      ? parser.push(decoder.decode(), { flush: true })
      : parser.push(decoder.decode(value, { stream: true }));
    for (const event of events) {
      if (event.type === "delta" && event.text) {
        receivedOutput = true;
        awaitingOpenAIText = false;
        lastOutputAt = Date.now();
      }
      if (usePages && event.type === "status" && event.phase === "thinking" && !awaitingOpenAIText) {
        awaitingOpenAIText = true;
        lastOutputAt = Date.now();
      }
      if (event.type === "done") sawDone = true;
      if (event.type === "error") sawError = true;
      yield event;
    }
    if (done) break;
  }

  const completion = chatStreamCompletionEvent({ sawDone, sawError });
  if (completion) yield completion;
}
