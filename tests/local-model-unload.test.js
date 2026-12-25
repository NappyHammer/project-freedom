import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("unloading WebGPU preserves chat when the user-hosted PocketPal adapter remains active", () => {
  const start = app.indexOf('$("#unload-model").addEventListener');
  const end = app.indexOf('$("#note-form").addEventListener', start);
  assert.ok(start >= 0 && end > start, "model unload handler must exist");
  const handler = app.slice(start, end);
  assert.ok(handler.includes("engine=null"));
  assert.ok(handler.includes("syncLocalChatAvailability()"));
  assert.ok(handler.includes('$("#stop-local-generation").disabled=true'));
  assert.ok(!handler.includes('$("#message-input").disabled=true'));
  assert.ok(!handler.includes('$("#send-button").disabled=true'));
  assert.ok(!handler.includes('$("#connection-status").textContent="AI NOT LOADED"'));
});
