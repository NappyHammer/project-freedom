import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("local model load reports model-download networking separately from GPU memory failures", () => {
  assert.ok(app.includes("const networkFailure=navigator.onLine===false"));
  assert.ok(app.includes("The WebLLM runtime is bundled locally."));
  assert.ok(app.includes("runtime or model assets are not cached on this device yet"));
  assert.ok(app.includes("The browser may have run out of memory"));
  assert.match(app, /loadVerifiedWebLLM/);
});
