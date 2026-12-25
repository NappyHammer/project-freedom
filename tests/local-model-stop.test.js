import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../app.js", import.meta.url), "utf8");

test("PocketPal cancellation aborts its request and failed WebGPU interrupts restore the active state", () => {
  const start = app.indexOf('$("#stop-local-generation").addEventListener');
  const end = app.indexOf('$("#clear-data").onclick=', start);
  assert.ok(start >= 0 && end > start, "local stop handler must exist");
  const handler = app.slice(start, end);
  assert.ok(handler.includes("if(!engine&&activeGenerationController){activeGenerationController.abort();return;}"),
    "PocketPal requests must be cancelled through their AbortController");
  assert.ok(handler.includes("if(engine){try{await engine.interruptGenerate();}catch(error){localStopRequested=false;"),
    "a failed WebGPU interrupt must restore the active generation state");
  assert.ok(handler.includes('$("#model-status").textContent="Could not stop generation: "+'),
    "WebGPU interrupt failures must be surfaced to the user");
  assert.ok(handler.includes('if(localGenerationActive)$("#stop-local-generation").disabled=false'),
    "the stop control must be restored after a failed WebGPU interrupt");
});
