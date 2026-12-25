import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("local model load reports offline runtime bootstrap separately from GPU memory failures", () => {
  assert.ok(app.includes("const networkFailure=navigator.onLine===false"));
  assert.ok(app.includes("The app shell can work offline, but local model startup still needs an internet connection"));
  assert.ok(app.includes("load the WebLLM runtime and model files"));
  assert.ok(app.includes("The browser may have run out of memory"));
  assert.match(app, /import\("https:\/\/esm\.run\/@mlc-ai\/web-llm@0\.2\.89"\)/);
});
