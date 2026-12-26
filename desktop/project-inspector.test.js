import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspectProject } from "./project-inspector.js";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-inspect-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("inspects bounded project structure and reports scripts without running them", async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, "core"), { recursive: true });
  await fs.mkdir(path.join(root, "tests"), { recursive: true });
  await fs.mkdir(path.join(root, "node_modules", "ignored"), { recursive: true });
  await fs.writeFile(path.join(root, "core", "engine.js"), "export const secret = 'not read';");
  await fs.writeFile(path.join(root, "tests", "engine.test.js"), "test('x', () => {});");
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
    scripts: { test: "node --test", build: "node build.js" }
  }));
  const result = await inspectProject(root);
  assert.equal(result.summary.sourceFileCount, 2);
  assert.equal(result.summary.testFileCount, 1);
  assert.deepEqual(result.packageScripts, { build: "node build.js", test: "node --test" });
  assert.equal(result.files.some(file => file.path.includes("node_modules")), false);
  assert.equal(Object.hasOwn(result.files.find(file => file.path === "core/engine.js"), "content"), false);
});

test("excludes secret-like paths and does not follow symlinks", async t => {
  const root = await fixture(t);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-outside-"));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "secrets.json"), '{"token":"hidden"}');
  await fs.writeFile(path.join(root, ".env"), "TOKEN=hidden");
  await fs.writeFile(path.join(outside, "outside.js"), "export {};");
  await fs.symlink(outside, path.join(root, "linked"), "dir");
  const result = await inspectProject(root);
  assert.equal(result.files.some(file => /secret|\.env|outside/.test(file.path)), false);
  assert.equal(result.skipped.symlinks, 1);
});

test("enforces entry and depth bounds", async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, "a", "b", "c"), { recursive: true });
  for (let index = 0; index < 20; index += 1) {
    await fs.writeFile(path.join(root, `file-${index}.txt`), "x");
  }
  const result = await inspectProject(root, { maxEntries: 5, maxDepth: 1 });
  assert.ok(result.scannedEntries <= 5);
  assert.equal(result.skipped.limitReached, true);
  assert.ok(result.directories.every(directory => !directory.includes("/")));
});

test("requires an explicit directory and rejects a file path", async t => {
  const root = await fixture(t);
  const file = path.join(root, "file.txt");
  await fs.writeFile(file, "x");
  await assert.rejects(() => inspectProject(" "), /explicit project directory/);
  await assert.rejects(() => inspectProject(file), /must be a directory/);
});
