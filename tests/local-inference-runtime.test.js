import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [app, worker, readme, inventory] = await Promise.all([
  readFile(new URL("../app.js", import.meta.url), "utf8"),
  readFile(new URL("../model-worker.js", import.meta.url), "utf8"),
  readFile(new URL("../README.md", import.meta.url), "utf8"),
  readFile(new URL("../capabilities.json", import.meta.url), "utf8")
]);

test("local inference accurately documents its runtime network dependency", () => {
  assert.match(app, /import\("https:\/\/esm\.run\/@mlc-ai\/web-llm@0\.2\.89"\)/);
  assert.match(worker, /from "https:\/\/esm\.run\/@mlc-ai\/web-llm@0\.2\.89"/);
  assert.match(readme, /WebLLM JavaScript runtime is fetched from `esm\.run`/);
  const capabilities = JSON.parse(inventory);
  const localInference = capabilities.capabilities.find(item => item.id === "local-text-inference");
  assert.ok(localInference?.limits.some(limit => /runtime is fetched from esm\.run/.test(limit)));
});
