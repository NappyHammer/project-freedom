import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [app, worker, readme, inventory] = await Promise.all([
  readFile(new URL("../app.js", import.meta.url), "utf8"),
  readFile(new URL("../model-worker.js", import.meta.url), "utf8"),
  readFile(new URL("../README.md", import.meta.url), "utf8"),
  readFile(new URL("../capabilities.json", import.meta.url), "utf8")
]);

test("local inference loads a locally bundled and integrity-verified WebLLM runtime", () => {
  assert.match(app, /loadVerifiedWebLLM/);
  assert.match(worker, /loadVerifiedWebLLM/);
  assert.equal(app.includes("esm.run/@mlc-ai/web-llm"), false);
  assert.equal(worker.includes("esm.run/@mlc-ai/web-llm"), false);
  assert.equal(readme.includes("esm.run"), false);
  const capabilities = JSON.parse(inventory);
  const localInference = capabilities.capabilities.find(item => item.id === "local-text-inference");
  assert.ok(localInference?.limits.some(limit => /first model load needs network access to fetch the runtime bundle, model weights, and model-library assets/i.test(limit)));
});
