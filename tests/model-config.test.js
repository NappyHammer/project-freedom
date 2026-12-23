import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [app, html, serviceWorker, modelWorker] = await Promise.all([
  readFile(new URL("../app.js", import.meta.url), "utf8"),
  readFile(new URL("../index.html", import.meta.url), "utf8"),
  readFile(new URL("../sw.js", import.meta.url), "utf8"),
  readFile(new URL("../model-worker.js", import.meta.url), "utf8")
]);

test("local AI model IDs match the built-in WebLLM catalog names", () => {
  const expected = [
    "SmolLM2-360M-Instruct-q4f16_1-MLC",
    "SmolLM2-360M-Instruct-q4f32_1-MLC",
    "Qwen2.5-0.5B-Instruct-q4f16_1-MLC"
  ];
  for (const id of expected) {
    assert.ok(app.includes('"'+id+'"'), "app.js must register "+id);
    assert.ok(html.includes('value="'+id+'"'), "index.html must offer "+id);
  }
  assert.match(app, /prebuiltAppConfig\?\.model_list\?\.some\(entry=>entry\.model_id===id\)/);
});

test("a non-shader-f16 model is available as the iPhone compatibility fallback", () => {
  assert.match(app, /SmolLM2-360M-Instruct-q4f32_1-MLC":\{[^}]*feature:null/);
  assert.match(app, /shader-f16/);
});

test("service worker cache references the current app script version", () => {
  const appVersion = html.match(/app\.js\?v=(\d+)/)?.[1];
  const cachedVersion = serviceWorker.match(/app\.js\?v=(\d+)/)?.[1];
  assert.ok(appVersion, "index.html must version app.js");
  assert.equal(cachedVersion, appVersion);
  assert.match(serviceWorker, /project-freedom-shell-v61/);
});

test("main thread and model worker use the same WebLLM release", () => {
  const mainVersion = app.match(/@mlc-ai\/web-llm@(\d+\.\d+\.\d+)/)?.[1];
  const workerVersion = modelWorker.match(/@mlc-ai\/web-llm@(\d+\.\d+\.\d+)/)?.[1];
  assert.ok(mainVersion);
  assert.equal(workerVersion, mainVersion);
});
