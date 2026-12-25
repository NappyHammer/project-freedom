import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("local generation is marked stopped only after the runtime interrupt succeeds", () => {
  const start = app.indexOf('$("#stop-local-generation").addEventListener');
  const end = app.indexOf('$("#clear-data").onclick=', start);
  assert.ok(start >= 0 && end > start, "local stop handler must exist");
  const handler = app.slice(start, end);
  assert.ok(handler.indexOf("await engine.interruptGenerate()") < handler.indexOf("localStopRequested=true;"),
    "stopped state must follow a successful interrupt");
  assert.ok(handler.includes('catch(error){$("#model-status").textContent="Could not stop generation: "+'));
  assert.ok(handler.includes('if(localGenerationActive&&engine)$("#stop-local-generation").disabled=false'));
});
