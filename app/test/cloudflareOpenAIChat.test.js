import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequest } from "../functions/api/chat/openai.ts";

function chat(extra = {}, signal) {
  return onRequest({ request: new Request("https://studio.test/api/chat/openai", {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-api-key": "test-key" },
    body: JSON.stringify({
      provider: "openai", model: "gpt-6.2-sol", reasoningEffort: "xhigh",
      messages: [{ role: "user", content: "Adjust contrast." }],
      source: "export function render() {}", ...extra,
    }),
    signal,
  }) });
}

function mockOpenAI(t, completion) {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (new URL(url).hostname === "raw.githubusercontent.com") return new Response(null, { status: 404 });
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer test-key");
    assert.equal(options.redirect, "manual");
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, "gpt-6.2-sol");
    assert.equal(payload.reasoning_effort, "xhigh");
    assert.equal(payload.stream, true);
    return completion(payload, options.signal);
  });
}

function reply(text, finish = "stop") {
  const choices = [{ delta: { content: text } }, { finish_reason: finish }];
  return new Response(choices.map(choice => "data: " + JSON.stringify({ choices: [choice] }) + "\n\n").join(""));
}

function untilAborted(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

test("OpenAI Pages stream sends heartbeats through 150 seconds without provider headers", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const provider = Promise.withResolvers();
  mockOpenAI(t, () => provider.promise);
  const response = await chat();
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.equal(response.headers.get("cache-control"), "no-store");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /"phase":"thinking"/);
  for (let elapsed = 0; elapsed < 165_000; elapsed += 15_000) {
    t.mock.timers.tick(15_000);
    assert.equal((await reader.read()).value, ": keep-alive\n\n");
  }
  provider.resolve(reply("Complete."));
  let tail = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    tail += value;
  }
  assert.match(tail, /"type":"delta","text":"Complete\."/);
  assert.match(tail, /"type":"done"/);
  assert.doesNotMatch(tail, /"type":"error"/);
});

test("canceling a Pages response before headers aborts the OpenAI request", async (t) => {
  const started = Promise.withResolvers();
  mockOpenAI(t, (_, signal) => {
    started.resolve(signal);
    return untilAborted(signal);
  });
  const response = await chat();
  const signal = await started.promise;
  await response.body.cancel();
  assert.equal(signal.aborted, true);
});

test("disconnecting during an automatic continuation aborts its upstream fetch", async (t) => {
  const client = new AbortController();
  const continuing = Promise.withResolvers();
  let calls = 0;
  mockOpenAI(t, (payload, signal) => {
    if (++calls === 1) return reply("Partial reply", "length");
    assert.ok(payload.messages.some(message => message.content === "Partial reply"));
    continuing.resolve(signal);
    return untilAborted(signal);
  });
  const response = await chat({}, client.signal);
  const signal = await continuing.promise;
  client.abort();
  assert.equal(signal.aborted, true);
  const text = await response.text();
  assert.doesNotMatch(text, /"type":"done"/);
  assert.equal(calls, 2);
});

test("Pages reports provider errors even after sending the initial thinking event", async (t) => {
  mockOpenAI(t, () => Response.json({ error: { message: "Rate limit reached" } }, { status: 429 }));
  const response = await chat();
  const text = await response.text();
  assert.match(text, /"type":"error"/);
  assert.match(text, /Rate limit reached/);
  assert.doesNotMatch(text, /"type":"done"/);
});

test("Pages rejects model discovery, other providers, and missing user keys", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected outbound request"));
  assert.equal((await chat({ action: "list-models" })).status, 400);
  assert.equal((await chat({ provider: "grok", model: "grok-4.6" })).status, 400);
  const missing = await onRequest({ request: new Request("https://studio.test/api/chat/openai", { method: "POST" }) });
  assert.equal(missing.status, 401);
  assert.equal(fetch.mock.callCount(), 0);
});
