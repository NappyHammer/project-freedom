import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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


test("cloud Firebase account changes invalidate all pending account-bound UI work", async () => {
  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /authSdk\.onAuthStateChanged\(auth, user => \{\s*const authEpoch = cloudAuthSession\.advance\(\);\s*cloudAgentWorkEpoch \+= 1;\s*setCloudAgentWorking\(false\);\s*if \(cloudAgentSend\) cloudAgentSend\.disabled = false;\s*clearCloudAgentHistory\(\);/);
  assert.match(app, /function clearCloudAgentHistory\(\) \{\s*cloudConversationSelectionVersion \+= 1;/);
  assert.match(app, /async function refreshCloudConversations\(authEpoch = cloudAuthSession\.capture\(\)\)/);
  assert.match(app, /async function selectCloudConversation\(conversationId, authEpoch = cloudAuthSession\.capture\(\)\)/);
  assert.match(app, /cloudAuthSession\.run\(authEpoch, \(\) => freedomWorkerRequest\("\/agent\/chat"/);
  assert.match(app, /freedomFirebaseAuth\?\.currentUser !== firebaseUser/);
  assert.match(app, /cloudAgentWorkEpoch \+= 1;\s*setCloudAgentWorking\(false\);/);
  assert.match(app, /if \(workEpoch === cloudAgentWorkEpoch\)/);
  assert.match(app, /const requestAuthEpoch = freedomFirebaseReady \? cloudAuthSession\.capture\(\) : null;/);
  assert.match(app, /requestAuthEpoch !== null && !cloudAuthSession\.isCurrent\(requestAuthEpoch\)/);
  assert.match(app, /response\.current && cloudAuthSession\.isCurrent\(authEpoch\)/);
  assert.match(app, /!response\.current \|\| !cloudAuthSession\.isCurrent\(authEpoch\)/);
  assert.match(app, /\["improvement-proposals", "code-patch-candidates", "freedom-task-list", "freedom-action-list", "freedom-audit-list"\]/);
});
