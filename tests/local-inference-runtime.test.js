import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [app, worker, readme, inventory] = await Promise.all([
  readFile(new URL("../app.js", import.meta.url), "utf8"),
  readFile(new URL("../model-worker.js", import.meta.url), "utf8"),
  readFile(new URL("../README.md", import.meta.url), "utf8"),
  readFile(new URL("../capabilities.json", import.meta.url), "utf8")
]);

test("local inference documents the same-origin runtime and first-download model dependency", () => {
  assert.match(app, /import\("\.\/webllm\.bundle\.js"\)/);
  assert.match(worker, /from "@mlc-ai\/web-llm"/);
  assert.match(readme, /WebLLM JavaScript runtime is built from a pinned upstream commit/);
  assert.match(readme, /app shell and runtime bundle are precached/);
  const capabilities = JSON.parse(inventory);
  const localInference = capabilities.capabilities.find(item => item.id === "local-text-inference");
  assert.ok(localInference?.limits.some(limit => /first-time model weights and model-specific libraries/i.test(limit)));
});
