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
  assert.ok(serviceWorker.includes("project-freedom-shell-v" + appVersion), "service worker cache name must match the app version");
});

test("main thread and model worker use the same WebLLM release", () => {
  const mainVersion = app.match(/@mlc-ai\/web-llm@(\d+\.\d+\.\d+)/)?.[1];
  const workerVersion = modelWorker.match(/@mlc-ai\/web-llm@(\d+\.\d+\.\d+)/)?.[1];
  assert.ok(mainVersion);
  assert.equal(workerVersion, mainVersion);
});


test("video studio UI is present and clearly describes the first renderer's limits", () => {
  assert.match(html, /id="video-gen-form"/);
  assert.match(html, /id="video-gen-prompt"/);
  assert.match(html, /id="video-gen-scenes"/);
  assert.match(html, /id="generated-video"/);
  assert.match(html, /id="download-generated-video"/);
  assert.match(html, /not native frame-by-frame AI video/);
});

test("video studio creates bounded scene sequences and renders with browser MediaRecorder", () => {
  assert.match(app, /Math\.max\(2, Math\.min\(4,/);
  assert.match(app, /freedomWorkerRequest\("\/agent\/image"/);
  assert.match(app, /canvas\.captureStream\(24\)/);
  assert.match(app, /new MediaRecorder\(stream/);
  assert.match(app, /URL\.createObjectURL\(blob\)/);
  assert.match(app, /sceneImages\.length/);
});


test("long-form video editor accepts multiple uploads and direct HTTPS video sources", () => {
  assert.match(html, /id="video-compile-form"/);
  assert.match(html, /id="video-compile-files"/);
  assert.match(html, /id="video-compile-urls"/);
  assert.match(html, /5\+ minutes/);
  assert.match(app, /files\.length \+ urls\.length > 30/);
  assert.match(app, /totalDuration > 30 \* 60/);
  assert.match(app, /renderLongCompilation\(sources, title/);
  assert.match(app, /audioContext\.createMediaStreamDestination/);
  assert.match(app, /canvas\.captureStream\(30\)/);
  assert.match(app, /Only valid HTTPS direct video file URLs are accepted/);
});

test("long-form video compilation keeps source access rights and DRM boundaries explicit", () => {
  assert.match(html, /footage you own or have permission to reuse/);
  assert.match(html, /will not bypass DRM, paywalls, or access controls/);
  assert.match(app, /parsed\.protocol !== "https:"/);
});

test("Internet video sources support validated per-clip trim ranges", () => {
  assert.match(app, /function parseVideoSourceLine\(value\)/);
  assert.match(app, /parts\.length > 3/);
  assert.match(app, /parsed\.protocol !== "https:"/);
  assert.match(app, /endAt <= startAt/);
  assert.match(app, /source\.endAt === null \|\| source\.endAt === undefined/);
  assert.match(app, /totalDuration \+= source\.endAt - source\.startAt/);
  assert.match(html, /start seconds \| end seconds/);
});


test("mature video mode is age-confirmed and limited to non-explicit adult storytelling", () => {
  assert.match(html, /id="video-gen-mature"/);
  assert.match(html, /Mature themes · 18\+ · non-explicit/);
  assert.match(html, /Explicit sexual video generation is not currently supported/);
  assert.match(app, /window\.confirm\("Confirm you are 18 or older/);
  assert.match(app, /all characters are clearly adults/);
  assert.match(app, /no nudity or explicit sexual activity/);
});


test("optional ComfyUI local image backend is configurable and uses its API", () => {
  assert.match(html, /id="comfy-image-enabled"/);
  assert.match(html, /id="comfy-image-endpoint"/);
  assert.match(html, /id="comfy-image-checkpoint"/);
  assert.match(app, /function generateWithComfy\(prompt, settings\)/);
  assert.match(app, /base \+ "\/prompt"/);
  assert.match(app, /base \+ "\/history\/"/);
  assert.match(app, /base \+ "\/view\?"/);
  assert.match(app, /Use HTTPS for a remote ComfyUI server/);
  assert.match(app, /settings\.enabled\s*\?\s*await generateWithComfy/);
});

test("unified assistant routes plain-language image, video, compilation, and research requests", async () => {
  assert.match(html, /id="unified-form"/);
  assert.match(html, /id="unified-input"/);
  assert.match(html, /id="unified-messages"/);
  const toolsView = html.slice(html.indexOf('<section class="view" id="tools">'), html.indexOf('<section class="view" id="approvals">'));
  assert.ok(toolsView.includes('id="local-model-choice"'));
  assert.ok(toolsView.includes('id="image-gen-form"'));
  assert.ok(toolsView.includes('id="cloud-agent-form"'));
  assert.doesNotMatch(app, /chatView\.append\(advanced\)/);
  assert.match(app, /thread\.append\(cloudAgentMessages\)/);
  const intent = await readFile(new URL("../unified-intent.js", import.meta.url), "utf8");
  assert.ok(app.includes('import { classifyUnifiedRequest } from "./unified-intent.js";'));
  assert.ok(app.includes('const intent = selectedFiles.length ? "chat" : classifyUnifiedRequest(request);'));
  assert.match(html, /id="unified-files"/);
  assert.ok(app.includes('import { readTextAttachments } from "./file-attachments.js";'));
  assert.match(intent, /export function classifyUnifiedRequest/);
  assert.ok(app.includes("cloudAgentForm.requestSubmit()"));
  assert.ok(app.includes('watchResult("generated-image"'));
  assert.ok(app.includes('watchResult("generated-video"'));
  assert.ok(app.includes('watchResult("compiled-video"'));
});


test("self-improvement foundation schedules safe dependency update proposals", async () => {
  const config = await readFile(new URL("../.github/dependabot.yml", import.meta.url), "utf8");
  const design = await readFile(new URL("../docs/SELF-IMPROVEMENT.md", import.meta.url), "utf8");
  const patrol = await readFile(new URL("../.github/workflows/background-improvement.yml", import.meta.url), "utf8");
  assert.match(config, /package-ecosystem: "npm"/);
  assert.match(config, /directory: "\/"/);
  assert.match(config, /directory: "\/backend"/);
  assert.match(config, /package-ecosystem: "github-actions"/);
  assert.match(config, /interval: "weekly"/);
  assert.match(design, /Never let a model change its own approval requirements/);
  assert.match(design, /isolated patch runner/);
  assert.ok(design.includes("does **not** write source code"));
  assert.match(patrol, /cron: "\*\/5 \* \* \* \*"/);
  assert.match(patrol, /github\.rest\.search\.repos/);
  assert.match(patrol, /License not confirmed/);
  assert.match(patrol, /No repository code is downloaded, executed, or installed/);
});


test("agent runtime includes structured capability-upgrade proposals with guarded storage", async () => {
  const runtime = await readFile(new URL("../backend/src/agent-runtime.js", import.meta.url), "utf8");
  const worker = await readFile(new URL("../backend/src/worker.js", import.meta.url), "utf8");
  assert.match(runtime, /name: "propose_capability_upgrade"/);
  assert.match(runtime, /No code was changed and nothing was deployed/);
  assert.ok(worker.includes('url.pathname === "/improvements"'));
  assert.match(worker, /approvalRequired/);
  assert.match(worker, /status: "proposed"/);
});


test("PocketPal provider is available in the UI and cached for offline app loading", async () => {
  const provider = await readFile(new URL("../pocketpal-provider.js", import.meta.url), "utf8");
  assert.match(app, /createPocketPalChatCompletion/);
  assert.match(app, /pocketPalActive\(\)/);
  assert.match(html, /id="pocketpal-url"/);
  assert.match(html, /id="pocketpal-key"/);
  assert.match(html, /id="pocketpal-enabled"/);
  assert.match(html, /id="pocketpal-test"/);
  assert.match(app, /syncLocalChatAvailability\(\)/);
  assert.match(app, /POCKETPAL READY/);
  assert.match(serviceWorker, /pocketpal-provider\.js/);
  assert.match(provider, /\/v1\/models/);
  assert.match(provider, /\/v1\/chat\/completions/);
});


test("Photos and Files are distinct in the PWA and photos stay on same-device PocketPal", async () => {
  const provider = await readFile(new URL("../pocketpal-provider.js", import.meta.url), "utf8");
  const nativeApp = await readFile(new URL("../ios/App/ProjectFreedomApp.swift", import.meta.url), "utf8");
  assert.match(html, /id="unified-photos-button"/);
  assert.match(html, /id="unified-photos" type="file" accept="image\/\*" multiple/);
  assert.match(html, /id="unified-files-button"/);
  assert.match(html, /id="unified-files" type="file" multiple/);
  assert.match(app, /async function preparePocketPalPhoto/);
  assert.match(app, /type: "image_url", image_url: \{ url \}/);
  assert.match(app, /Remote endpoints are blocked for image attachments/);
  assert.match(app, /No cloud fallback was attempted/);
  assert.match(provider, /data:image\\\/(?:jpeg|png|webp);base64/);
  assert.match(nativeApp, /PhotosPicker\(selection: \$selectedPhotos/);
  assert.match(nativeApp, /VNRecognizeTextRequest\(\)/);
  assert.match(nativeApp, /data:image\/jpeg;base64,/);
  assert.match(nativeApp, /PocketPalError.imageEndpointMustBeLocal/);
  assert.match(nativeApp, /selectedPhotoData\.isEmpty/);
});

test("PocketPal credentials remain tab-scoped and requests have a bounded timeout", () => {
  const provider = readFile(new URL("../pocketpal-provider.js", import.meta.url), "utf8");
  return provider.then(source => {
    assert.match(source, /REQUEST_TIMEOUT_MS = 180_000/);
    assert.match(source, /controller\.abort\(\)/);
    assert.match(app, /sessionStorage\.setItem\(POCKETPAL_KEY_SESSION/);
    assert.match(app, /localStorage\.setItem\(POCKETPAL_SETTINGS_KEY,JSON\.stringify\(\{baseUrl,enabled\}\)\)/);
    assert.doesNotMatch(app, /localStorage\.setItem\(POCKETPAL_SETTINGS_KEY[^;]*apiKey/);
  });
});


test("conversation history UI is nested below the single main navigation menu", () => {
  assert.match(html, /id="conversation-sidebar"/);
  assert.match(html, /id="app-nav-toggle"/);
  assert.doesNotMatch(html, /id="conversation-toggle"/);
  assert.ok(html.indexOf('data-view="settings"') < html.indexOf('class="drawer-history-title">Chat history</div>'));
  assert.ok(html.indexOf('class="drawer-history-title">Chat history</div>') < html.indexOf('id="conversation-sidebar"'));
  assert.match(html, /id="new-conversation"/);
  assert.match(html, /id="conversation-list"/);
  assert.match(app, /freedomWorkerRequest\("\/agent\/conversations"\)/);
  assert.match(app, /freedomWorkerRequest\("\/agent\/history\?conversationId="/);
  assert.match(app, /body: \{ message, conversationId: activeConversationId \}/);
  assert.match(app, /function createCloudConversation\(authEpoch = cloudAuthSession\.capture\(\)\)/);
  assert.match(app, /async function deleteCloudConversation\(conversationId\)/);
  assert.match(app, /cloudConversationSelectionVersion/);
  assert.match(app, /function setCloudAgentWorking\(isWorking\)/);
  assert.match(app, /if \(cloudAgentIsWorking\) return;/);
  assert.match(app, /button\.disabled = cloudAgentIsWorking/);
  assert.match(app, /setCloudAgentWorking\(true\)/);
  assert.match(app, /setCloudAgentWorking\(false\)/);
  assert.match(app, /selectionVersion !== cloudConversationSelectionVersion/);
  assert.match(app, /cloudAuthSession\.isCurrent\(authEpoch\)/);
  assert.match(app, /\/agent\/conversations\//);
  const appVersion = html.match(/app\.js\?v=(\d+)/)?.[1];
  assert.ok(appVersion, "index.html must declare the current app version");
  assert.ok(serviceWorker.includes("project-freedom-shell-v" + appVersion));
});


test("native iOS chat separates Photos and Files and performs photo OCR on-device", async () => {
  const nativeApp = await readFile(new URL("../ios/App/ProjectFreedomApp.swift", import.meta.url), "utf8");
  assert.match(nativeApp, /import PhotosUI/);
  assert.match(nativeApp, /import Vision/);
  assert.match(nativeApp, /PhotosPicker\(selection: \$selectedPhotos, maxSelectionCount: 4, matching: \.images/);
  assert.match(nativeApp, /\.fileImporter\([\s\S]*?isPresented: \$isImportingFiles/);
  assert.match(nativeApp, /VNRecognizeTextRequest\(\)/);
  assert.match(nativeApp, /VNImageRequestHandler\(cgImage: cgImage\)\.perform/);
  assert.match(nativeApp, /On-device OCR from photo/);
  assert.match(nativeApp, /General visual image understanding is not supported yet/);
  assert.match(nativeApp, /accessibilityLabel\("Choose photos"\)/);
  assert.match(nativeApp, /accessibilityLabel\("Choose files"\)/);
});

test("chat composer opens distinct Photos and Files pickers and never silently sends unsupported photos", async () => {
  assert.match(html, /id="unified-photos-button"[^>]*>Photos/);
  assert.match(html, /id="unified-files-button"[^>]*>Files/);
  assert.match(html, /id="unified-photos" type="file" accept="image\/\*"[^>]*hidden/);
  assert.match(html, /id="unified-files" type="file"[^>]*hidden/);
  assert.match(app, /photoButton\?\.addEventListener\("click", \(\) => photoInput\?\.click\(\)\)/);
  assert.match(app, /filesButton\?\.addEventListener\("click", \(\) => fileInput\?\.click\(\)\)/);
  assert.match(app, /if \(selectedPhotos\.length\)[\s\S]*?Your photos have not been sent/);
  assert.match(serviceWorker, /project-freedom-shell-v101/);
});
