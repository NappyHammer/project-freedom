import test from "node:test";
import assert from "node:assert/strict";
import { createSessionEpoch } from "../core/session-epoch.js";

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("returns results only while the captured account session is current", async () => {
  const session = createSessionEpoch();
  const epoch = session.capture();
  const result = await session.run(epoch, async () => "private history");
  assert.deepEqual(result, { current: true, value: "private history" });
  assert.equal(session.isCurrent(epoch), true);
});

test("discards a response that completes after the account session changes", async () => {
  const session = createSessionEpoch();
  const epoch = session.capture();
  const pending = deferred();
  const result = session.run(epoch, () => pending.promise);
  session.advance();
  pending.resolve(["old account conversation"]);
  assert.deepEqual(await result, { current: false });
});

test("suppresses errors from obsolete requests but preserves current-session errors", async () => {
  const session = createSessionEpoch();
  const epoch = session.capture();
  const pending = deferred();
  const result = session.run(epoch, () => pending.promise);
  session.advance();
  pending.reject(new Error("old account request failed"));
  assert.deepEqual(await result, { current: false });
  await assert.rejects(session.run(session.capture(), async () => {
    throw new Error("current account request failed");
  }), /current account request failed/);
});

test("rejects invalid operations and never reuses an old epoch", async () => {
  const session = createSessionEpoch();
  const oldEpoch = session.capture();
  assert.equal(session.advance(), oldEpoch + 1);
  assert.equal(session.isCurrent(oldEpoch), false);
  assert.deepEqual(await session.run(oldEpoch, async () => "must not run"), { current: false });
  await assert.rejects(session.run(session.capture(), null), /session operation/);
});
