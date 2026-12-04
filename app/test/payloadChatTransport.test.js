import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "../../payload-pilot/src/app/api/chat/route.ts";

function chat(extra = {}, signal, headers = {}) {
  return POST(new Request("https://studio.test/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-user-api-key": "test-key", ...headers },
    body: JSON.stringify({
      provider: "openai", model: "gpt-6.2-sol", reasoningEffort: "xhigh",
      messages: [{ role: "user", content: "Adjust contrast." }],
      source: "export function render() {}", ...extra,
    }),
    signal,
  }));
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

test("Payload OpenAI stream sends heartbeats through 150 seconds without provider headers", async (t) => {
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

test("canceling a Payload response before headers aborts the OpenAI request", async (t) => {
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

test("Payload reports provider errors even after sending the initial thinking event", async (t) => {
  mockOpenAI(t, () => Response.json({ error: { message: "Rate limit reached for test-key" } }, { status: 429 }));
  const response = await chat();
  const text = await response.text();
  assert.match(text, /"type":"error"/);
  assert.match(text, /Rate limit reached/);
  assert.doesNotMatch(text, /test-key/);
  assert.doesNotMatch(text, /"type":"done"/);
});

test("checks keys, origin, and request shape before sending anything upstream", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected outbound request"));
  assert.equal((await chat({}, undefined, { origin: "https://other.test" })).status, 403);
  assert.equal((await chat({}, undefined, { "sec-fetch-site": "same-site" })).status, 403);
  assert.equal((await chat({}, undefined, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await chat({}, undefined, { "x-user-api-key": "" })).status, 401);
  assert.equal((await chat({}, undefined, { "x-user-api-key": "two words" })).status, 400);
  assert.equal((await chat({}, undefined, { "content-type": "text/plain" })).status, 415);
  assert.equal((await chat({ action: "unknown" })).status, 400);
  assert.equal((await chat({ model: 1 })).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test("accepts same-origin browser requests through the Next.js proxy", async (t) => {
  mockOpenAI(t, () => reply("Complete."));
  const response = await chat({}, undefined, {
    origin: "https://studio.public.test",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /"type":"done"/);
});

test("list model errors cannot reflect API keys or redirect credentials", async (t) => {
  let calls = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/models");
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    if (++calls === 1) {
      return Response.json({ error: { message: "Invalid test-key" } }, { status: 401 });
    }
    return Response.redirect("https://other.test", 308);
  });
  const denied = await chat({ action: "list-models" });
  assert.equal(denied.status, 502);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  assert.deepEqual(await denied.json(), { error: "Invalid [redacted]" });
  const redirect = await chat({ action: "list-models" });
  assert.equal(redirect.status, 502);
  assert.match((await redirect.json()).error, /redirected/);
  assert.equal(fetch.mock.callCount(), 2);
});

test("all non-OpenAI streams publish a thinking event and cancel before upstream headers", async (t) => {
  for (const [provider, model, host, keyHeader] of [
    ["anthropic", "claude-sonnet-5", "api.anthropic.com", "x-api-key"],
    ["gemini", "gemini-3.6-flash", "generativelanguage.googleapis.com", "x-goog-api-key"],
    ["grok", "grok-4.6", "api.x.ai", "Authorization"],
  ]) {
    await t.test(provider, async (t) => {
      const started = Promise.withResolvers();
      t.mock.method(globalThis, "fetch", async (url, options) => {
        if (new URL(url).hostname === "raw.githubusercontent.com") return new Response(null, { status: 404 });
        assert.equal(new URL(url).hostname, host);
        assert.equal(options.redirect, "manual");
        assert.equal(options.headers[keyHeader], keyHeader === "Authorization" ? "Bearer test-key" : "test-key");
        started.resolve(options.signal);
        return untilAborted(options.signal);
      });
      const response = await chat({ provider, model });
      const reader = response.body.getReader();
      const { value } = await reader.read();
      assert.match(new TextDecoder().decode(value), /"phase":"thinking"/);
      const signal = await started.promise;
      await reader.cancel();
      assert.equal(signal.aborted, true);
    });
  }
});
