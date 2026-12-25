import test from "node:test";
import assert from "node:assert/strict";
import { createSerialQueue } from "../core/serial-queue.js";

test("serial queue preserves write order even when earlier writes are asynchronous", async () => {
  const queue = createSerialQueue();
  const events = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = queue.run(async () => { events.push("first:start"); await gate; events.push("first:end"); });
  const second = queue.run(async () => { events.push("second"); });
  await Promise.resolve();
  assert.deepEqual(events, ["first:start"]);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(events, ["first:start", "first:end", "second"]);
});

test("a failed write does not prevent later queued writes from completing", async () => {
  const queue = createSerialQueue();
  const first = queue.run(async () => { throw new Error("write failed"); });
  const second = queue.run(async () => "recovered");
  await assert.rejects(first, /write failed/);
  assert.equal(await second, "recovered");
  await queue.idle();
});

test("idle waits for every operation already queued", async () => {
  const queue = createSerialQueue();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let finished = false;
  queue.run(async () => { await gate; finished = true; });
  const idle = queue.idle();
  await Promise.resolve();
  assert.equal(finished, false);
  release();
  await idle;
  assert.equal(finished, true);
});
