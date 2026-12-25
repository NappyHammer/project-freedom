import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { MemoryStore, createWebStorageMemoryAdapter } from "../core/memory-store.js";
import { clearLegacyMemory, migrateLegacyMemory } from "../core/legacy-memory.js";

function storage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    key(index) { return [...values.keys()][index] ?? null; },
    get length() { return values.size; }
  };
}

function storeFor(target) {
  return new MemoryStore({ adapter: createWebStorageMemoryAdapter(target) });
}

test("migrates legacy notes and history, then removes their old copies", async () => {
  const target = storage({
    "freedom-notes-v1": JSON.stringify(["old note"]),
    "freedom-chat-v1": JSON.stringify([{ role: "user", content: "old chat" }])
  });
  const result = await migrateLegacyMemory({ storage: target, memoryStore: storeFor(target) });
  assert.deepEqual(result.migrated, ["freedom-notes-v1", "freedom-chat-v1"]);
  assert.deepEqual(result.preserved, []);
  assert.deepEqual(JSON.parse(target.getItem("project-freedom:notes")), ["old note"]);
  assert.deepEqual(JSON.parse(target.getItem("project-freedom:chat")), [{ role: "user", content: "old chat" }]);
  assert.equal(target.getItem("freedom-notes-v1"), null);
  assert.equal(target.getItem("freedom-chat-v1"), null);
});

test("cleans stale legacy duplicates when current records already exist", async () => {
  const target = storage({
    "project-freedom:notes": JSON.stringify(["current note"]),
    "freedom-notes-v1": JSON.stringify(["stale note"])
  });
  const result = await migrateLegacyMemory({ storage: target, memoryStore: storeFor(target) });
  assert.deepEqual(result.cleaned, ["freedom-notes-v1"]);
  assert.deepEqual(JSON.parse(target.getItem("project-freedom:notes")), ["current note"]);
  assert.equal(target.getItem("freedom-notes-v1"), null);
});

test("preserves a legacy copy when the current record is corrupt", async () => {
  const target = storage({
    "project-freedom:notes": "{broken",
    "freedom-notes-v1": JSON.stringify(["recoverable note"])
  });
  const result = await migrateLegacyMemory({ storage: target, memoryStore: storeFor(target) });
  assert.equal(result.preserved.length, 1);
  assert.equal(target.getItem("freedom-notes-v1"), JSON.stringify(["recoverable note"]));
  assert.equal(target.getItem("project-freedom:notes"), "{broken");
});

test("explicit clear removes legacy copies so they cannot resurrect deleted data", () => {
  const target = storage({
    "freedom-notes-v1": JSON.stringify(["deleted note"]),
    "freedom-chat-v1": JSON.stringify([{ role: "assistant", content: "deleted chat" }])
  });
  assert.equal(clearLegacyMemory(target), 2);
  assert.equal(target.getItem("freedom-notes-v1"), null);
  assert.equal(target.getItem("freedom-chat-v1"), null);
});

test("the app waits for migration before clear and removes all legacy copies", async () => {
  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  assert.ok(app.includes('await localMemoryInitialization.catch(()=>{});await runCorePlan([{id:"clear-notes"'));
  assert.match(app, /clearLegacyMemory\(localStorage\)/);
  assert.match(app, /localMemoryInitialization = initializeLocalMemory\(\)/);
  assert.match(app, /migrateLegacyMemory\(\{ storage: localStorage, memoryStore \}\)/);
});

test("conversation saves are serialized and stale writes are skipped after clear", async () => {
  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /let historyEpoch = 0, historyWriteChain = Promise\.resolve\(\)/);
  assert.match(app, /historyWriteChain\.catch\(\(\) => \{\}\)\.then\(async\(\) => \{ if\(epoch!==historyEpoch\)return false/);
  assert.match(app, /historyEpoch\+=1;try\{await localMemoryInitialization\.catch\(\(\)=>\{\}\);await historyWriteChain\.catch\(\(\)=>\{\}\);/);
  assert.match(app, /if\(conversationEpoch!==historyEpoch\)\{pending\.remove\(\);return;\}/);
  assert.match(app, /await persistHistory\(conversationEpoch\)/);
  assert.match(app, /history=\[\];clearLegacyMemory\(localStorage\)/);
  assert.match(app, /localDataClearing = false/);
  assert.match(app, /if\(localDataClearing\|\|!confirm\(/);
  assert.match(app, /if\(!value\|\|localDataClearing\|\|\(!engine/);
});
