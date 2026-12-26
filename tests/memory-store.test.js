import test from "node:test";
import assert from "node:assert/strict";
import { MemoryStore, createWebStorageMemoryAdapter } from "../core/memory-store.js";

function createStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    get length() { return values.size; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    key(index) { return [...values.keys()][index] ?? null; },
    values
  };
}

test("stores and retrieves JSON values through an asynchronous adapter", async () => {
  const storage = createStorage();
  const store = new MemoryStore({ adapter: createWebStorageMemoryAdapter(storage) });
  await store.set("profile", { facts: ["prefers local models"], count: 2 });
  assert.deepEqual(await store.get("profile"), { facts: ["prefers local models"], count: 2 });
  assert.deepEqual(await store.get("missing", []), []);
});

test("isolates namespaces and only clears its own records", async () => {
  const storage = createStorage({ "other:profile": "{\"keep\":true}" });
  const adapter = createWebStorageMemoryAdapter(storage);
  const store = new MemoryStore({ adapter, namespace: "freedom" });
  await store.set("notes", ["one"]);
  await store.set("chat", []);
  assert.deepEqual(await store.list(), ["chat", "notes"]);
  assert.equal(await store.clear(), 2);
  assert.deepEqual([...storage.values.keys()], ["other:profile"]);
});

test("rejects invalid keys, namespaces, adapters, and size limits", async () => {
  const adapter = createWebStorageMemoryAdapter(createStorage());
  assert.throws(() => new MemoryStore({ adapter, namespace: "Not Valid" }), /namespace/);
  assert.throws(() => new MemoryStore({ adapter: {} }), /adapter/);
  assert.throws(() => new MemoryStore({ adapter, maxBytes: 0 }), /maxBytes/);
  const store = new MemoryStore({ adapter });
  await assert.rejects(store.get("../secret"), /stable lowercase/);
});

test("does not overwrite or silently hide corrupt persisted data", async () => {
  const storage = createStorage({ "project-freedom:notes": "{broken" });
  const store = new MemoryStore({ adapter: createWebStorageMemoryAdapter(storage) });
  await assert.rejects(store.get("notes"), error => error.code === "MEMORY_CORRUPT");
  await assert.rejects(store.set("notes", ["replacement"]), error => error.code === "MEMORY_CORRUPT");
  assert.equal(storage.getItem("project-freedom:notes"), "{broken");
});

test("enforces serialized value size and rejects unsupported values", async () => {
  const storage = createStorage();
  const store = new MemoryStore({ adapter: createWebStorageMemoryAdapter(storage), maxBytes: 12 });
  await assert.rejects(store.set("notes", "this is too large"), error => error.code === "MEMORY_TOO_LARGE");
  await assert.rejects(store.set("notes", undefined), /JSON-serializable/);
  assert.equal(storage.getItem("project-freedom:notes"), null);
});

test("deletes individual records without affecting other namespaces", async () => {
  const storage = createStorage();
  const store = new MemoryStore({ adapter: createWebStorageMemoryAdapter(storage) });
  await store.set("notes", ["a"]);
  await store.set("chat", []);
  await store.delete("notes");
  assert.deepEqual(await store.get("notes", []), []);
  assert.deepEqual(await store.get("chat"), []);
});


test("propagates storage quota failures without replacing the last good record", async () => {
  const storage = createStorage();
  const adapter = createWebStorageMemoryAdapter(storage);
  const store = new MemoryStore({ adapter });
  await store.set("notes", ["last known good"]);
  const previous = storage.getItem("project-freedom:notes");
  const writeError = new Error("Storage quota exceeded");
  storage.setItem = () => { throw writeError; };

  await assert.rejects(store.set("notes", ["new value"]), error => error === writeError);
  await assert.rejects(store.set("chat", ["new conversation"]), error => error === writeError);
  assert.equal(storage.getItem("project-freedom:notes"), previous);
  assert.equal(storage.getItem("project-freedom:chat"), null);
});


test("retrieves bounded lexical memory matches and skips corrupt or oversized records", async () => {
  const storage = createStorage();
  const store = new MemoryStore({ adapter: createWebStorageMemoryAdapter(storage), maxBytes: 128 * 1024 });
  await store.set("project.architecture", {
    summary: "Project Freedom uses local inference and an independent model runtime.",
    notes: ["The model must run without hosted services."]
  });
  await store.set("food.preference", "Likes spicy noodles and rice.");
  storage.setItem("project-freedom:corrupt", "{bad");
  await store.set("large.record", "x".repeat(70 * 1024));

  const results = await store.search("local inference model runtime", { limit: 3 });
  assert.equal(results[0].key, "project.architecture");
  assert.ok(results[0].score >= 3);
  assert.equal(results.some(result => result.key === "corrupt" || result.key === "large.record"), false);
  assert.deepEqual(await store.search("unmatched phrase"), []);
});

test("validates memory search query and resource bounds", async () => {
  const store = new MemoryStore({ adapter: createWebStorageMemoryAdapter(createStorage()) });
  await assert.rejects(store.search(""), /non-empty query/);
  await assert.rejects(store.search("ok", { limit: 100 }), /limits/);
  await assert.rejects(store.search("ok", { maxValueBytes: 2 * 1024 * 1024 }), /limits/);
});
