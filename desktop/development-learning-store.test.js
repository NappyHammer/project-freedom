import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDevelopmentLearningStore } from "./development-learning-store.js";

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-learning-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
const entry = {
  taskCategory: "coding",
  patchSha256: "a".repeat(64),
  changedFiles: 2,
  testsPassed: 18,
  testsFailed: 0,
  baselineScore: 0.72,
  candidateScore: 0.78,
  outcome: "accepted_for_review",
  reasonCode: "success"
};

test("appends structured, versioned records without storing prompts or source diffs", async t => {
  const root = await directory(t);
  const store = createDevelopmentLearningStore(root);
  const saved = await store.append(entry);
  assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.previousHash, "0".repeat(64));
  assert.equal(saved.hash.length, 64);
  assert.equal(Object.hasOwn(saved, "prompt"), false);
  assert.equal(Object.hasOwn(saved, "diff"), false);
  assert.equal((await store.list()).length, 1);
});

test("serializes concurrent appends and verifies the hash chain", async t => {
  const root = await directory(t);
  const store = createDevelopmentLearningStore(root);
  const [first, second] = await Promise.all([store.append(entry), store.append({
    ...entry, patchSha256: "b".repeat(64), outcome: "rejected", reasonCode: "test_failure"
  })]);
  assert.equal(second.previousHash, first.hash);
  const records = await store.list();
  assert.equal(records.length, 2);
  assert.equal(records[1].previousHash, records[0].hash);
});

test("rejects free-form prompt fields and invalid metrics", async t => {
  const store = createDevelopmentLearningStore(await directory(t));
  await assert.rejects(() => store.append({ ...entry, prompt: "private prompt" }), /approved/);
  await assert.rejects(() => store.append({ ...entry, candidateScore: 1.2 }), /between 0 and 1/);
});

test("records failed cycles that have no patch fingerprint", async t => {
  const store = createDevelopmentLearningStore(await directory(t));
  const saved = await store.append({
    ...entry,
    patchSha256: null,
    changedFiles: 0,
    testsPassed: null,
    testsFailed: null,
    baselineScore: null,
    candidateScore: null,
    outcome: "abandoned",
    reasonCode: "manual_review"
  });
  assert.equal(saved.patchSha256, null);
  assert.equal(saved.testsPassed, null);
  assert.equal(saved.testsFailed, null);
  assert.equal((await store.list()).length, 1);
});

test("detects tampering before appending or reading", async t => {
  const root = await directory(t);
  const store = createDevelopmentLearningStore(root);
  await store.append(entry);
  const raw = await fs.readFile(store.file, "utf8");
  await fs.writeFile(store.file, raw.replace('"testsPassed":18', '"testsPassed":99'));
  await assert.rejects(() => store.list(), /integrity check failed/);
  await assert.rejects(() => store.append(entry), /integrity check failed/);
});

test("rejects symlinked learning-store files", async t => {
  const root = await directory(t);
  const outside = path.join(root, "outside.jsonl");
  await fs.writeFile(outside, "");
  const store = createDevelopmentLearningStore(root);
  await fs.symlink(outside, store.file);
  await assert.rejects(() => store.append(entry), /regular file/);
});
