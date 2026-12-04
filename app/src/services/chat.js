import {
  buildChatRequest,
  chatStreamCompletionEvent,
  createChatSseParser,
} from "../lib/chatPayload.js";

const CHAT_PATH = "/api/chat";
const CHAT_PROVIDERS = new Set(["openai", "anthropic", "gemini", "grok"]);
const RESPONSE_IDLE_TIMEOUT_MS = 60_000;
const OPENAI_REASONING_IDLE_TIMEOUT_MS = 15 * 60_000;

export function chatStreamUrl(provider) {
  return CHAT_PROVIDERS.has(provider) ? CHAT_PATH : null;
}

function requestChat(body, apiKey, signal) {
  return fetch(CHAT_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-user-api-key": apiKey.trim() },
    redirect: "error",
    credentials: "same-origin",
    body: JSON.stringify(body),
    signal,
  });
}

async function readChatError(response, fallback) {
  let text;
  try {
    text = await response.text();
    const payload = JSON.parse(text);
    if (typeof payload?.error === "string") return payload.error;
    if (payload?.error?.message) return String(payload.error.message);
    if (payload?.message) return String(payload.message);
  } catch {
    if (text && response.headers.get("content-type")?.startsWith("text/plain")) return text;
  }
  return fallback;
}

export async function listAvailableProviderModels(
  provider,
  apiKey,
  { signal } = {}
) {
  if (!chatStreamUrl(provider) || !apiKey?.trim()) return [];

  const response = await requestChat({ action: "list-models", provider }, apiKey, signal);

  if (!response.ok) {
    throw new Error(await readChatError(response, `${provider} model discovery failed (${response.status})`));
  }

  const payload = await response.json();
  return Array.isArray(payload?.models) ? payload.models : [];
}

/**
 * Stream the selected provider through the same-origin chat route.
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
  if (!chatStreamUrl(provider)) {
    yield {
      type: "error",
      message: "The selected chat provider is unavailable.",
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

  const response = await requestChat(
    buildChatRequest({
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
    }),
    apiKey,
    signal,
  );

  if (!response.ok) {
    const message = await readChatError(response, `Chat request failed (${response.status})`);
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
  let awaitingOpenAIText = provider === "openai";
  let sawDone = false;
  let sawError = false;

  try {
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
              timeoutId = setTimeout(
                () => resolve({ timedOut: true }),
                remainingOutputMs
              );
            }),
          ]);
        } finally {
          clearTimeout(timeoutId);
        }
      }
      if (result.timedOut) {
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
        if (provider === "openai" && event.type === "status" && event.phase === "thinking" && !awaitingOpenAIText) {
          awaitingOpenAIText = true;
          lastOutputAt = Date.now();
        }
        if (event.type === "done") sawDone = true;
        if (event.type === "error") sawError = true;
        yield event;
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  const completion = chatStreamCompletionEvent({ sawDone, sawError });
  if (completion) yield completion;
}
