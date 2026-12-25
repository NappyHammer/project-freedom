import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("local memory restoration is represented by a shared initialization promise", () => {
  assert.match(app, /let localMemoryInitialization = Promise\.resolve\(\)/);
  assert.match(app, /localMemoryInitialization = initializeLocalMemory\(\)/);
  assert.match(app, /await localMemoryInitialization;status\.textContent="Checking device GPU support…"/);
  assert.match(app, /\$\("#note-form"\)\.addEventListener\("submit",async e=>\{e\.preventDefault\(\);try\{await localMemoryInitialization;/);
});

test("explicit local data clearing waits for migration and removes legacy records", () => {
  const start = app.indexOf('$("#clear-data").onclick=');
  const end = app.indexOf("async function migrateLegacyLocalMemory", start);
  assert.ok(start >= 0 && end > start, "clear-data handler must exist before the migration helper");
  const handler = app.slice(start, end);
  assert.match(handler, /await localMemoryInitialization\.catch\(\(\)=>\{\}\)/);
  const clearOperation = handler.indexOf('await runCorePlan([{id:"clear-notes"');
  const removeNotes = handler.indexOf('localStorage.removeItem("freedom-notes-v1")');
  const removeChat = handler.indexOf('localStorage.removeItem("freedom-chat-v1")');
  assert.ok(clearOperation >= 0 && removeNotes > clearOperation && removeChat > removeNotes,
    "legacy records are removed only after the namespaced clear succeeds");
});
