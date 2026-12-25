import test from "node:test";
import assert from "node:assert/strict";
import { unloadModelAndTerminate } from "../core/model-lifecycle.js";

test("gracefully unloads the engine before terminating its worker", async () => {
  const events = [];
  const result = await unloadModelAndTerminate({
    engine: { async unload() { events.push("unload"); } },
    worker: { terminate() { events.push("terminate"); } }
  });
  assert.deepEqual(events, ["unload", "terminate"]);
  assert.deepEqual(result, { timedOut: false, error: null });
});

test("terminates the worker after an engine unload failure", async () => {
  let terminated = false;
  const result = await unloadModelAndTerminate({
    engine: { async unload() { throw new Error("GPU context lost"); } },
    worker: { terminate() { terminated = true; } }
  });
  assert.equal(terminated, true);
  assert.equal(result.timedOut, false);
  assert.match(result.error.message, /GPU context lost/);
});

test("terminates a wedged worker after the bounded unload timeout", async () => {
  let terminated = false;
  const result = await unloadModelAndTerminate({
    engine: { unload() { return new Promise(() => {}); } },
    worker: { terminate() { terminated = true; } },
    timeoutMs: 5
  });
  assert.equal(terminated, true);
  assert.equal(result.timedOut, true);
  assert.equal(result.error, null);
});

test("rejects invalid timeout configuration", async () => {
  await assert.rejects(unloadModelAndTerminate({ timeoutMs: 0 }), /positive number/);
});
