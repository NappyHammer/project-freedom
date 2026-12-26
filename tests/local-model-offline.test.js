import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("local model load reports offline runtime bootstrap separately from GPU memory failures", () => {
  assert.ok(app.includes("const networkFailure=navigator.onLine===false"));
  assert.ok(app.includes("The WebLLM runtime is bundled with the app."));
  assert.ok(app.includes("First-time model setup still needs internet to download model weights and model-specific libraries."));
  assert.ok(app.includes("The browser may have run out of memory"));
  assert.match(app, /import\("\.\/webllm\.bundle\.js"\)/);
});
