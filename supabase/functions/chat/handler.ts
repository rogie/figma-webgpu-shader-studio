import { isAllowedModel, isProvider, MODELS, type Provider } from "./models.ts";
import { buildCurrentShaderTurn, buildSystemPrompt } from "./prompt.ts";
import { anthropicOutputConfig } from "./anthropic.ts";
import { loadFigmaAuthoringReference } from "./figmaAuthoringReference.mjs";
import { resolveOpenAIReasoningEffort } from "./openaiModels.mjs";
import { FIGMA_SHADER_SKILL_REVISION } from "../_shared/figmaShaderGuidance.mjs";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-user-api-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "X-Figma-Skill-Revision",
};

type Attachment = {
  kind?: "image" | "video";
  name?: string;
  mimeType?: string;
  dataBase64?: string;
};

type ChatMessage = {
  role: "user" | "assistant" | "system";
  content: string;
  attachments?: Attachment[];
};

type RequestBody = {
  action?: "list-models";
  provider?: string;
  model?: string;
  messages?: ChatMessage[];
  source?: string;
  kind?: string;
  fileName?: string;
  features?: { isAnimated?: boolean; usesMouse?: boolean };
  mode?: "agent" | "plan";
  reasoningEffort?: unknown;
  compileError?: string;
};

function jsonResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function sseEncode(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

async function providerError(response: Response, label: string): Promise<Error> {
  const detail = await response.text();
  try {
    const message = JSON.parse(detail)?.error?.message;
    if (typeof message === "string" && message) return new Error(message);
  } catch {
    // Providers may return plain text during an outage.
  }
  return new Error(detail || `${label} request failed (${response.status})`);
}

type ChatStatusPhase = "thinking" | "responding";
type ExtractedStreamEvent = {
  text?: string | null;
  error?: string | null;
  status?: ChatStatusPhase | null;
  truncated?: boolean;
  completed?: boolean;
};

const OPENAI_MAX_COMPLETION_TOKENS = 128_000;
const ANTHROPIC_MAX_OUTPUT_TOKENS = 32_768;
const GEMINI_MAX_OUTPUT_TOKENS = 65_536;
const MAX_AUTO_CONTINUATIONS = 8;
const CONTINUATION_STITCH_BUFFER_CHARS = 1024;
const CONTINUATION_PROMPT = [
  "Continue exactly where your previous response stopped.",
  "Do not repeat any text or code already returned.",
  "If you were inside a code fence, continue its contents without opening a new fence.",
  "Finish the complete response, including the closing code fence when applicable.",
].join(" ");

function withContinuation(
  messages: ChatMessage[],
  partialResponse: string,
): ChatMessage[] {
  return [
    ...messages,
    { role: "assistant", content: partialResponse },
    { role: "user", content: CONTINUATION_PROMPT },
  ];
}

export function stitchContinuation(
  existing: string,
  continuation: string,
): string {
  const maxOverlap = Math.min(
    existing.length,
    continuation.length,
    CONTINUATION_STITCH_BUFFER_CHARS,
  );
  for (let size = maxOverlap; size >= 16; size -= 1) {
    if (existing.endsWith(continuation.slice(0, size))) {
      return continuation.slice(size);
    }
  }

  // Strip a redundant language-labelled opener, but preserve a bare fence
  // because it may be the closing fence for the original response.
  const fenceCount = existing.match(/```/g)?.length ?? 0;
  if (fenceCount % 2 === 1) {
    return continuation.replace(/^\s*```[\w.+-]+\s*\n/, "");
  }
  return continuation;
}

function sseStreamFromUpstream(
  upstream: Response | ((signal: AbortSignal) => Promise<Response>),
  extractDelta: (
    json: Record<string, unknown>,
  ) => string | null | ExtractedStreamEvent,
  continueUpstream?: (partialResponse: string, signal?: AbortSignal) => Promise<Response>,
  clientSignal?: AbortSignal,
): Response {
  const connection = new AbortController();
  const abortConnection = () => connection.abort();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const decoder = new TextDecoder();
  let buffer = "";
  const encoder = new TextEncoder();
  let lastStatus: ChatStatusPhase | null = null;
  let accumulatedText = "";
  let streamTruncated = false;
  let streamCompleted = false;
  let streamFailed = false;
  let continuationCount = 0;
  let continuationBase = "";
  let continuationBuffer = "";
  let continuationStitched = true;

  const emitText = (
    text: string,
    controller: ReadableStreamDefaultController<Uint8Array>,
  ) => {
    if (!text) return;
    accumulatedText += text;
    controller.enqueue(encoder.encode(sseEncode({ type: "delta", text })));
  };

  const flushContinuationBuffer = (
    controller: ReadableStreamDefaultController<Uint8Array>,
  ) => {
    if (continuationStitched || !continuationBuffer) return;
    const stitched = stitchContinuation(continuationBase, continuationBuffer);
    continuationBuffer = "";
    continuationStitched = true;
    emitText(stitched, controller);
  };

  const emitData = (
    data: string,
    controller: ReadableStreamDefaultController<Uint8Array>,
  ) => {
    if (!data || streamFailed) return;
    if (data === "[DONE]") {
      streamCompleted = true;
      return;
    }
    try {
      const json = JSON.parse(data) as Record<string, unknown>;
      if (json.type === "error") {
        streamFailed = true;
        const err = json.error as { message?: string } | undefined;
        controller.enqueue(
          encoder.encode(
            sseEncode({
              type: "error",
              message: err?.message || "Provider stream error",
            }),
          ),
        );
        return;
      }
      const providerError = json.error as { message?: string } | undefined;
      if (
        providerError &&
        typeof providerError === "object" &&
        providerError.message
      ) {
        streamFailed = true;
        controller.enqueue(
          encoder.encode(
            sseEncode({
              type: "error",
              message: providerError.message,
            }),
          ),
        );
        return;
      }
      const extracted = extractDelta(json);
      const text =
        typeof extracted === "string" ? extracted : extracted?.text;
      const error =
        typeof extracted === "object" && extracted ? extracted.error : null;
      const status =
        typeof extracted === "object" && extracted ? extracted.status : null;
      const truncated =
        typeof extracted === "object" && extracted
          ? extracted.truncated
          : false;
      if (truncated) streamTruncated = true;
      if (typeof extracted === "object" && extracted?.completed) {
        streamCompleted = true;
      }
      if (
        status &&
        (status === "thinking" || status === "responding") &&
        status !== lastStatus
      ) {
        lastStatus = status;
        controller.enqueue(
          encoder.encode(sseEncode({ type: "status", phase: status })),
        );
      }
      if (error) {
        streamFailed = true;
        controller.enqueue(
          encoder.encode(sseEncode({ type: "error", message: error })),
        );
      }
      if (text) {
        if (!continuationStitched) {
          continuationBuffer += text;
          if (
            continuationBuffer.length >= CONTINUATION_STITCH_BUFFER_CHARS
          ) {
            flushContinuationBuffer(controller);
          }
        } else {
          emitText(text, controller);
        }
      }
    } catch {
      // Skip malformed provider chunks.
    }
  };

  const emitLines = (
    input: string,
    controller: ReadableStreamDefaultController<Uint8Array>,
    flush = false,
  ) => {
    buffer += input;
    const lines = buffer.split("\n");
    buffer = flush ? "" : (lines.pop() ?? "");
    if (flush && lines.at(-1) === "") lines.pop();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      emitData(trimmed.slice(5).trim(), controller);
    }
    if (flush && buffer.trim().startsWith("data:")) {
      emitData(buffer.trim().slice(5).trim(), controller);
      buffer = "";
    }
  };

  let cancelled = false;
  return new Response(
    new ReadableStream({
      start(controller) {
        if (typeof upstream === "function") {
          if (clientSignal?.aborted) abortConnection();
          else clientSignal?.addEventListener("abort", abortConnection, { once: true });
          lastStatus = "thinking";
          controller.enqueue(encoder.encode(sseEncode({ type: "status", phase: lastStatus })));
          const keepAlive = encoder.encode(": keep-alive\n\n");
          heartbeat = setInterval(() => controller.enqueue(keepAlive), 15_000);
        }
        void (async () => {
          try {
            const response = typeof upstream === "function" ? await upstream(connection.signal) : upstream;
            if (cancelled) {
              await response.body?.cancel();
              return;
            }
            if (!response.ok || !response.body) throw new Error(`Upstream error ${response.status}`);
            reader = response.body.getReader();
            while (!cancelled) {
              const { done, value } = await reader.read();
              if (cancelled) return;
              if (done) {
                emitLines(decoder.decode(), controller, true);
                flushContinuationBuffer(controller);
                if (streamFailed) {
                  controller.close();
                  return;
                }
                if (streamTruncated) {
                  if (
                    !continueUpstream ||
                    continuationCount >= MAX_AUTO_CONTINUATIONS
                  ) {
                    controller.enqueue(
                      encoder.encode(
                        sseEncode({
                          type: "error",
                          message:
                            `The response was still truncated after ${MAX_AUTO_CONTINUATIONS} automatic continuations.`,
                        }),
                      ),
                    );
                    controller.close();
                    return;
                  }

                  continuationCount += 1;
                  continuationBase = accumulatedText;
                  continuationBuffer = "";
                  continuationStitched = false;
                  streamTruncated = false;
                  streamCompleted = false;
                  buffer = "";
                  lastStatus = null;
                  controller.enqueue(
                    encoder.encode(
                      sseEncode({ type: "status", phase: "thinking" }),
                    ),
                  );
                  lastStatus = "thinking";
                  const nextUpstream = await continueUpstream(accumulatedText, connection.signal);
                  if (cancelled) {
                    await nextUpstream.body?.cancel();
                    return;
                  }
                  if (!nextUpstream.ok || !nextUpstream.body) {
                    throw await providerError(nextUpstream, "Continuation");
                  }
                  reader.releaseLock();
                  reader = nextUpstream.body.getReader();
                  continue;
                }
                const outcome = streamCompleted
                  ? { type: "done" }
                  : { type: "error", message: "The provider stream ended before completing its response." };
                controller.enqueue(encoder.encode(sseEncode(outcome)));
                controller.close();
                return;
              }
              emitLines(decoder.decode(value, { stream: true }), controller);
            }
          } catch (error) {
            if (cancelled) return;
            const message =
              error instanceof Error
                ? error.message
                : "Provider stream disconnected";
            controller.enqueue(
              encoder.encode(
                sseEncode({
                  type: "error",
                  message,
                }),
              ),
            );
            controller.close();
          } finally {
            clearInterval(heartbeat);
            clientSignal?.removeEventListener("abort", abortConnection);
            reader?.releaseLock();
          }
        })();
      },
      cancel() {
        cancelled = true;
        clearInterval(heartbeat);
        abortConnection();
        return reader?.cancel();
      },
    }),
    {
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    },
  );
}

function validAttachments(attachments: Attachment[] | undefined): Attachment[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.filter(
    (a) =>
      a &&
      typeof a.dataBase64 === "string" &&
      a.dataBase64.length > 0 &&
      typeof a.mimeType === "string" &&
      a.mimeType.length > 0,
  );
}

function assertProviderAttachments(provider: Provider, attachments: Attachment[]) {
  for (const attachment of attachments) {
    const kind = attachment.kind === "video" ? "video" : "image";
    if (kind === "video" && provider !== "gemini") {
      throw new Error("Video attachments are only supported with Gemini.");
    }
    if (kind === "image" && !attachment.mimeType!.startsWith("image/")) {
      throw new Error("Invalid image MIME type.");
    }
    if (kind === "video" && !attachment.mimeType!.startsWith("video/")) {
      throw new Error("Invalid video MIME type.");
    }
  }
}

function toOpenAIMessages(system: string, messages: ChatMessage[]) {
  return [
    { role: "system", content: system },
    ...messages.map((m) => {
      const attachments = validAttachments(m.attachments).filter(
        (a) => (a.kind || "image") === "image",
      );
      if (m.role !== "user" || attachments.length === 0) {
        return { role: m.role, content: m.content };
      }
      return {
        role: "user",
        content: [
          { type: "text", text: m.content || "Please use this image as context." },
          ...attachments.map((a) => ({
            type: "image_url",
            image_url: {
              url: `data:${a.mimeType};base64,${a.dataBase64}`,
            },
          })),
        ],
      };
    }),
  ];
}

function toAnthropicMessages(messages: ChatMessage[]) {
  return messages.map((m) => {
    const attachments = validAttachments(m.attachments).filter(
      (a) => (a.kind || "image") === "image",
    );
    if (m.role !== "user" || attachments.length === 0) {
      return { role: m.role, content: m.content };
    }
    return {
      role: "user",
      content: [
        {
          type: "text",
          text: m.content || "Please use this image as context.",
        },
        ...attachments.map((a) => ({
          type: "image",
          source: {
            type: "base64",
            media_type: a.mimeType,
            data: a.dataBase64,
          },
        })),
      ],
    };
  });
}

function toGeminiContents(messages: ChatMessage[]) {
  return messages.map((m) => {
    const attachments = validAttachments(m.attachments);
    const parts: Array<Record<string, unknown>> = [];
    if (m.content?.trim()) {
      parts.push({ text: m.content });
    } else if (attachments.length) {
      parts.push({ text: "Please use this media as context for the shader." });
    }
    for (const a of attachments) {
      parts.push({
        inlineData: {
          mimeType: a.mimeType,
          data: a.dataBase64,
        },
      });
    }
    return {
      role: m.role === "assistant" ? "model" : "user",
      parts,
    };
  });
}

async function streamOpenAICompatible(
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
  options: {
    url: string;
    label: string;
    reasoningEffort?: string;
    streamWhileConnecting?: boolean;
    signal?: AbortSignal;
  },
): Promise<Response> {
  const fetchCompletion = (partialResponse = "", signal?: AbortSignal) =>
    fetch(options.url, {
      method: "POST",
      signal,
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        ...(options.reasoningEffort === undefined ? {} : { reasoning_effort: options.reasoningEffort }),
        stream: true,
        max_completion_tokens: OPENAI_MAX_COMPLETION_TOKENS,
        messages: toOpenAIMessages(
          system,
          partialResponse
            ? withContinuation(messages, partialResponse)
            : messages,
        ),
      }),
    });
  const connect = async (signal?: AbortSignal) => {
    const response = await fetchCompletion("", signal);
    if (!response.ok || !response.body) throw await providerError(response, options.label);
    return response;
  };
  const upstream = options.streamWhileConnecting ? connect : await connect();

  return sseStreamFromUpstream(upstream, (json) => {
    const choices = json.choices as
      | Array<{
          delta?: {
            content?: string;
            reasoning_content?: string;
            role?: string;
          };
          finish_reason?: string | null;
        }>
      | undefined;
    const choice = choices?.[0];
    if (choice?.finish_reason === "length") {
      return { truncated: true };
    }
    const delta = choice?.delta?.content;
    if (choice?.finish_reason === "stop") {
      return { text: delta, completed: true };
    }
    if (choice?.finish_reason) {
      return { error: `The provider stopped without a complete reply (${choice.finish_reason}).` };
    }
    if (typeof delta === "string" && delta) {
      return { text: delta, status: "responding" };
    }
    if (
      choice?.delta?.role ||
      (typeof choice?.delta?.reasoning_content === "string" &&
        choice.delta.reasoning_content)
    ) {
      return { status: "thinking" };
    }
    return null;
  }, fetchCompletion, options.signal);
}

async function streamOpenAI(
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
  reasoningEffort: string | undefined,
  streamWhileConnecting: boolean,
  signal: AbortSignal,
): Promise<Response> {
  return streamOpenAICompatible(apiKey, model, system, messages, {
    url: "https://api.openai.com/v1/chat/completions",
    label: "OpenAI",
    reasoningEffort,
    streamWhileConnecting,
    signal,
  });
}

async function streamGrok(
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
): Promise<Response> {
  return streamOpenAICompatible(apiKey, model, system, messages, {
    url: "https://api.x.ai/v1/chat/completions",
    label: "Grok",
  });
}

async function listProviderModels(
  provider: Provider,
  apiKey: string,
): Promise<Response> {
  let upstream: Response;
  if (provider === "openai") {
    upstream = await fetch("https://api.openai.com/v1/models", {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });
  } else if (provider === "grok") {
    upstream = await fetch("https://api.x.ai/v1/models", {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });
  } else if (provider === "anthropic") {
    upstream = await fetch("https://api.anthropic.com/v1/models?limit=1000", {
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
    });
  } else {
    upstream = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      {
        headers: {
          "x-goog-api-key": apiKey,
        },
      },
    );
  }

  if (!upstream.ok) {
    const text = await upstream.text();
    throw new Error(text || `${provider} error ${upstream.status}`);
  }

  const payload = await upstream.json() as {
    data?: Array<{ id?: string }>;
    models?: Array<{
      name?: string;
      supportedGenerationMethods?: string[];
    }>;
  };
  const ids = provider === "gemini"
    ? (payload.models || [])
      .filter((entry) =>
        entry.supportedGenerationMethods?.includes("generateContent")
      )
      .map((entry) => entry.name?.replace(/^models\//, ""))
    : (payload.data || []).map((entry) => entry?.id);
  const availableIds = new Set(
    ids.filter((id): id is string => typeof id === "string"),
  );
  const models = MODELS.filter(
    (entry) => entry.provider === provider && availableIds.has(entry.id),
  );

  return jsonResponse(200, { models });
}

async function streamAnthropic(
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
  mode: "agent" | "plan",
): Promise<Response> {
  const fetchCompletion = (partialResponse = "") => {
    const requestBody: Record<string, unknown> = {
      model,
      max_tokens: ANTHROPIC_MAX_OUTPUT_TOKENS,
      stream: true,
      system,
      messages: toAnthropicMessages(
        partialResponse
          ? withContinuation(messages, partialResponse)
          : messages,
      ),
    };
    const outputConfig = anthropicOutputConfig(model, mode);
    if (outputConfig) requestBody.output_config = outputConfig;
    return fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });
  };
  const upstream = await fetchCompletion();

  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text();
    throw new Error(text || `Anthropic error ${upstream.status}`);
  }

  return sseStreamFromUpstream(upstream, (json) => {
    if (json.type === "message_stop") {
      return { completed: true };
    }
    if (json.type === "message_start") {
      return { status: "thinking" };
    }
    if (
      json.type === "content_block_start" &&
      (json.content_block as { type?: string } | undefined)?.type ===
        "thinking"
    ) {
      return { status: "thinking" };
    }
    if (
      json.type === "content_block_delta" &&
      (json.delta as { type?: string } | undefined)?.type ===
        "thinking_delta"
    ) {
      return { status: "thinking" };
    }
    if (
      json.type === "content_block_delta" &&
      (json.delta as { type?: string; text?: string } | undefined)?.type ===
        "text_delta"
    ) {
      const text = (json.delta as { text?: string }).text;
      return typeof text === "string" && text
        ? { text, status: "responding" }
        : null;
    }
    if (
      json.type === "message_delta" &&
      (json.delta as { stop_reason?: string } | undefined)?.stop_reason ===
        "max_tokens"
    ) {
      return { truncated: true };
    }
    if (json.type === "message_delta") {
      const reason = (json.delta as { stop_reason?: string } | undefined)?.stop_reason;
      if (reason && reason !== "end_turn" && reason !== "stop_sequence") {
        return { error: `Anthropic stopped without a complete reply (${reason}).` };
      }
    }
    return null;
  }, fetchCompletion);
}

async function streamGemini(
  apiKey: string,
  model: string,
  system: string,
  messages: ChatMessage[],
): Promise<Response> {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${
      encodeURIComponent(model)
    }:streamGenerateContent?alt=sse`;

  // Keep enough output room for a full module, but cap hidden reasoning so the
  // first visible token does not take minutes to arrive.
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
  };
  if (/gemini-(2\.5|3)/.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 2048 };
  }

  const fetchCompletion = (partialResponse = "") =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: toGeminiContents(
          partialResponse
            ? withContinuation(messages, partialResponse)
            : messages,
        ),
        generationConfig,
      }),
    });
  const upstream = await fetchCompletion();

  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text();
    throw new Error(text || `Gemini error ${upstream.status}`);
  }

  return sseStreamFromUpstream(upstream, (json) => {
    const promptFeedback = json.promptFeedback as
      | { blockReason?: string; blockReasonMessage?: string }
      | undefined;
    if (promptFeedback?.blockReason) {
      return {
        error:
          promptFeedback.blockReasonMessage ||
          `Gemini blocked the request (${promptFeedback.blockReason}).`,
      };
    }
    const candidates = json.candidates as
      | Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        finishReason?: string;
        finishMessage?: string;
      }>
      | undefined;
    const candidate = candidates?.[0];
    const parts = candidate?.content?.parts;
    const truncated = candidate?.finishReason === "MAX_TOKENS";
    const completed = candidate?.finishReason === "STOP";
    if (candidate?.finishReason && !truncated && !completed) {
      return { error: candidate.finishMessage || `Gemini stopped without a complete reply (${candidate.finishReason}).` };
    }
    if (!Array.isArray(parts)) {
      return { truncated, completed };
    }
    const text = parts
      .filter((part) => !part?.thought)
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
    if (text) {
      return {
        text,
        status: "responding",
        truncated,
        completed,
      };
    }
    if (
      parts.some(
        (part) =>
          part?.thought && typeof part?.text === "string" && part.text.length > 0,
      )
    ) {
      return { status: "thinking", truncated, completed };
    }
    return { truncated, completed };
  }, fetchCompletion);
}

export async function handleChat(req: Request, { openAIStreamOnly = false } = {}) {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  const apiKey = req.headers.get("x-user-api-key")?.trim();
  if (!apiKey) {
    return jsonResponse(401, {
      error: "Missing x-user-api-key. Add your provider API key in Settings.",
    });
  }

  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(400, { error: "Invalid JSON body" });
  }

  if (!body || typeof body !== "object") {
    return jsonResponse(400, { error: "Expected a chat request object" });
  }
  const provider = body.provider as Provider;
  if (openAIStreamOnly && (provider !== "openai" || body.action !== undefined)) {
    return jsonResponse(400, { error: "This endpoint streams OpenAI chat requests only." });
  }
  if (body.action === "list-models") {
    if (!isProvider(provider)) {
      return jsonResponse(400, {
        error: "provider must be openai, anthropic, gemini, or grok",
      });
    }
    try {
      return await listProviderModels(provider, apiKey);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return jsonResponse(502, { error: message });
    }
  }

  const model = body.model?.trim() ?? "";
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const source = typeof body.source === "string" ? body.source : "";
  const kind = body.kind === "fill" ? "fill" : "effect";
  const fileName = typeof body.fileName === "string" ? body.fileName : "main.ts";
  const mode = body.mode === "plan" ? "plan" : "agent";

  if (!isProvider(provider)) {
    return jsonResponse(400, {
      error: "provider must be openai, anthropic, gemini, or grok",
    });
  }
  if (!isAllowedModel(provider, model)) {
    return jsonResponse(400, { error: `Model not allowed: ${provider}/${model}` });
  }
  const reasoningEffort = provider === "openai"
    ? resolveOpenAIReasoningEffort(model, body.reasoningEffort)
    : undefined;
  if (
    provider === "openai" &&
    body.reasoningEffort !== undefined &&
    body.reasoningEffort !== "default" &&
    reasoningEffort === undefined
  ) {
    return jsonResponse(400, { error: `Choose a supported reasoning effort for ${model}, or use Default.` });
  }
  if (!source.trim()) {
    return jsonResponse(400, { error: "source is required" });
  }
  if (messages.length === 0) {
    return jsonResponse(400, { error: "messages is required" });
  }

  const history: ChatMessage[] = [];
  for (const m of messages) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) continue;
    const attachments = validAttachments(m.attachments);
    const content = typeof m.content === "string" ? m.content : "";
    if (!content.trim() && attachments.length === 0) continue;
    history.push({
      role: m.role,
      content,
      attachments: attachments.length ? attachments : undefined,
    });
  }

  const latestUserTurn = history.findLast((message) => message.role === "user");
  if (!latestUserTurn) {
    return jsonResponse(400, { error: "A user message is required" });
  }
  latestUserTurn.content = buildCurrentShaderTurn({
    source,
    fileName,
    features: body.features,
    compileError: typeof body.compileError === "string" ? body.compileError : "",
  }, latestUserTurn.content);

  try {
    const allAttachments = history.flatMap((m) => m.attachments || []);
    assertProviderAttachments(provider, allAttachments);
    const officialReference = await loadFigmaAuthoringReference();
    const skillRevision = officialReference
      ? `${FIGMA_SHADER_SKILL_REVISION}/${officialReference.revision}`
      : FIGMA_SHADER_SKILL_REVISION;
    const system = buildSystemPrompt({
      kind,
      mode,
      officialReference: officialReference?.text,
    });

    let response: Response;
    if (provider === "openai") {
      response = await streamOpenAI(apiKey, model, system, history, reasoningEffort, openAIStreamOnly, req.signal);
    } else if (provider === "grok") {
      response = await streamGrok(apiKey, model, system, history);
    } else if (provider === "anthropic") {
      response = await streamAnthropic(apiKey, model, system, history, mode);
    } else {
      response = await streamGemini(apiKey, model, system, history);
    }
    response.headers.set("X-Figma-Skill-Revision", skillRevision);
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return jsonResponse(502, { error: message });
  }
}
