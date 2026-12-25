import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MemoryStore } from "../core/memory-store.js";
import { createNodeFileMemoryAdapter } from "../core/node-file-memory-adapter.js";

test("workstation file adapter persists namespaced JSON across store instances", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "freedom-memory-"));
  try {
    const adapter = createNodeFileMemoryAdapter(path.join(root, "private"));
    const first = new MemoryStore({ adapter, namespace: "project-freedom" });
    await first.set("notes", [{ text: "kept locally" }]);
    const second = new MemoryStore({ adapter: createNodeFileMemoryAdapter(path.join(root, "private")) });
    assert.deepEqual(await second.get("notes"), [{ text: "kept locally" }]);
    assert.deepEqual(await second.list(), ["notes"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workstation adapter isolates namespaces and supports clear and delete", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "freedom-memory-"));
  try {
    const adapter = createNodeFileMemoryAdapter(root);
    const one = new MemoryStore({ adapter, namespace: "one" });
    const two = new MemoryStore({ adapter, namespace: "two" });
    await one.set("notes", ["one"]);
    await two.set("notes", ["two"]);
    await one.delete("notes");
    assert.deepEqual(await one.get("notes", []), []);
    assert.deepEqual(await two.get("notes"), ["two"]);
    assert.equal(await two.clear(), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workstation adapter rejects unsafe keys and uses private file permissions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "freedom-memory-"));
  try {
    const adapter = createNodeFileMemoryAdapter(root);
    await assert.rejects(adapter.setItem("../outside", "bad"), /identifiers/);
    const store = new MemoryStore({ adapter });
    await store.set("notes", ["private"]);
    const files = await (await import("node:fs/promises")).readdir(root);
    const record = files.find(name => name.endsWith(".memory"));
    const mode = (await stat(path.join(root, record))).mode & 0o777;
    if (process.platform !== "win32") assert.equal(mode, 0o600);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
