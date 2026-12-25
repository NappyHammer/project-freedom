import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("Stop cancels the active provider even when an idle WebGPU engine is also loaded", () => {
  const start = app.indexOf('$("#stop-local-generation").addEventListener');
  const end = app.indexOf('$("#clear-data").onclick=', start);
  assert.ok(start >= 0 && end > start, "local stop handler must exist");
  const handler = app.slice(start, end);
  assert.ok(handler.includes("if(activeGenerationUsesPocketPal&&activeGenerationController){activeGenerationController.abort();return;}"),
    "PocketPal cancellation must be selected by the active provider, not by WebGPU engine presence");
  assert.ok(handler.includes("if(engine){try{await engine.interruptGenerate();}catch(error){localStopRequested=false;"),
    "WebGPU generations must continue using their native interrupt path");
  assert.ok(handler.includes('$("#model-status").textContent="Could not stop generation: "+'),
    "WebGPU interrupt failures must be surfaced to the user");
  assert.ok(handler.includes('if(localGenerationActive)$("#stop-local-generation").disabled=false'),
    "the stop control must be restored after a failed WebGPU interrupt");
  assert.ok(app.includes("activeGenerationUsesPocketPal=usePocketPal;"),
    "the selected provider must be recorded when generation starts");
  assert.ok(app.includes("activeGenerationUsesPocketPal=false;"),
    "the selected provider must be cleared when generation finishes");
});
