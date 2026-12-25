import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("local memory restoration is represented by a shared initialization promise", () => {
  assert.match(app, /let localMemoryInitialization = Promise\.resolve\(\)/);
  assert.match(app, /localMemoryInitialization = initializeLocalMemory\(\)/);
  assert.match(app, /await localMemoryInitialization;status\.textContent="Checking device GPU support…"/);
  assert.match(app, /\$\("#note-form"\)\.addEventListener\("submit",async e=>\{e\.preventDefault\(\);try\{if\(localDataClearing\)return;await localMemoryInitialization;/);
});

test("explicit local data clearing waits for migration and removes legacy records", () => {
  const start = app.indexOf('$("#clear-data").onclick=');
  const end = app.indexOf("async function migrateLegacyLocalMemory", start);
  assert.ok(start >= 0 && end > start, "clear-data handler must exist before the migration helper");
  const handler = app.slice(start, end);
  assert.match(handler, /await localMemoryInitialization\.catch\(\(\)=>\{\}\)/);
  const clearOperation = handler.indexOf('await runCorePlan([{id:"clear-notes"');
  const removeLegacy = handler.indexOf("clearLegacyMemory(localStorage)");
  assert.ok(clearOperation >= 0 && removeLegacy > clearOperation,
    "legacy records are removed only after the namespaced clear succeeds");
});

test("local data clear forms a barrier against concurrent model and persistence writes", () => {
  assert.match(app, /const localMemoryWrites = createSerialQueue\(\)/);
  assert.ok(app.includes("localMemoryWrites.run(()=>runCorePlan("), "memory mutations must use the serial write queue");
  const start = app.indexOf('$("#clear-data").onclick=');
  const end = app.indexOf("async function migrateLegacyLocalMemory", start);
  const handler = app.slice(start, end);
  assert.ok(handler.includes("if(localGenerationActive||localTaskActive||localPlanningActive)"));
  assert.ok(handler.indexOf("localDataClearing=true") < handler.indexOf("await localMemoryWrites.idle()"));
  assert.ok(handler.indexOf("await localMemoryWrites.idle()") < handler.indexOf('await runCorePlan([{id:"clear-notes"'));
  assert.ok(handler.includes("finally{localDataClearing=false"));
});
