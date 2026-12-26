import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
const worker = fs.readFileSync(new URL("../backend/src/worker.js", import.meta.url), "utf8");
const runtime = fs.readFileSync(new URL("../backend/src/agent-runtime.js", import.meta.url), "utf8");

test("hosted image generation is disabled by default in the UI", () => {
  assert.match(html, /Image generation · local-first/);
  assert.match(html, /integrated local image engine is still in development/);
  assert.match(html, /id="hosted-image-enabled"/);
  const checkbox = html.match(/<input id="hosted-image-enabled"[^>]*>/)?.[0] || "";
  assert.ok(checkbox);
  assert.doesNotMatch(checkbox, /checked/);
  assert.doesNotMatch(html, /Default: Cloudflare FLUX/);
});

test("image and video scenes share one explicit backend selector", () => {
  assert.match(app, /function readHostedImageOptIn\(\)/);
  assert.match(app, /localStorage\.getItem\(HOSTED_IMAGE_OPT_IN_KEY\) === "true"/);
  assert.match(app, /if \(readHostedImageOptIn\(\)\)/);
  assert.match(app, /body: \{ prompt, allowHostedProvider: true \}/);
  assert.match(app, /No image backend is enabled/);
  assert.match(app, /const result = await generateProjectImage\(prompt\)/);
  assert.match(app, /generateProjectImage\(scenePrompt\.slice\(0, 1500\)\)/);
  assert.doesNotMatch(app.slice(app.indexOf("videoGenerationForm?.addEventListener"), app.indexOf("const videoCompileForm")), /\/agent\/image/);
});

test("the Worker and image runtime independently require hosted opt-in", () => {
  assert.match(worker, /body\.allowHostedProvider !== true/);
  assert.match(worker, /allowHostedProvider: body\.allowHostedProvider/);
  assert.match(runtime, /allowHostedProvider = false/);
  assert.match(runtime, /allowHostedProvider !== true/);
  assert.match(runtime, /Hosted image generation requires explicit user opt-in/);
});
