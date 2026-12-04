import assert from "node:assert/strict";
import test from "node:test";
import { checkedCloudResponse, cloudFetch, formatCloudError, isTransientCloudWriteError } from "./cloudFetch.js";

test("cloud fetch reports a transient timeout for a request that hangs", async (context) => {
  const original = globalThis.fetch;
  globalThis.fetch = (_input, { signal }) =>
    new Promise((_, reject) => {
      const keepAlive = setTimeout(() => {}, 100);
      signal.addEventListener("abort", () => {
        clearTimeout(keepAlive);
        reject(signal.reason);
      }, { once: true });
    });
  context.after(() => { globalThis.fetch = original; });
  await assert.rejects(cloudFetch("/api/studio", {}, 15), (error) => {
    assert.ok(isTransientCloudWriteError(error));
    assert.match(formatCloudError(error), /too long to respond/);
    return true;
  });
});

test("server conflict codes keep their status and do not request an automatic retry", async () => {
  await assert.rejects(checkedCloudResponse(Response.json({ code: "40001", error: "shader_state_conflict" }, { status: 409 })), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.code, "40001");
    assert.equal(isTransientCloudWriteError(error), false);
    return true;
  });
});
