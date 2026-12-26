import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const app = await readFile(new URL("app.js", root), "utf8");
const browserCapabilities = await readFile(new URL("core/browser-capabilities.js", root), "utf8");
const legacyMemory = await readFile(new URL("core/legacy-memory.js", root), "utf8");
const html = await readFile(new URL("index.html", root), "utf8");
const css = await readFile(new URL("styles.css", root), "utf8");
const sw = await readFile(new URL("sw.js", root), "utf8");
const workerSource = await readFile(new URL("model-worker.js", root), "utf8");
const verifiedModule = await readFile(new URL("core/verified-module.js", root), "utf8");
const packageJson = JSON.parse(await readFile(new URL("package.json", root), "utf8"));

test("Memoh connection pins authenticated requests to the original HTTPS origin", () => {
  assert.match(app, /url\.protocol !== "https:"/);
  assert.match(app, /The server address changed while connected/);
  assert.match(app, /The saved Memoh connection is incomplete/);
  assert.match(app, /cache: "no-store"/);
});

test("Memoh tool decisions only expose one-time approval choices", () => {
  assert.match(app, /choice\.kind === "allow_once" \|\| choice\.kind === "reject_once"/);
  assert.doesNotMatch(app, /choice\.kind === "allow_always"/);
  assert.match(app, /type: "tool_approval_response"/);
  assert.match(app, /decision: reject \? "reject" : "approve"/);
  assert.match(app, /reason: reject \? reasonInput\.value\.trim\(\) : undefined/);
});

test("Memoh user-input requests support text, single-select, and multi-select answers", () => {
  assert.match(app, /type: "user_input_response"/);
  assert.match(app, /question\.kind === "single_select" \|\| question\.kind === "multi_select"/);
  assert.match(app, /answer\.option_ids/);
  assert.match(app, /answer\.custom_text/);
  assert.match(app, /answer\.text = control\.textInput\.value\.trim\(\)/);
  assert.match(app, /canceled: true/);
});

test("Memoh active runs expose an explicit abort control and reconcile control acknowledgements", () => {
  assert.match(html, /id="memoh-abort"/);
  assert.match(app, /type: "abort"/);
  assert.match(app, /item\.type === "control_ack"/);
  assert.match(app, /pending\.buttons\?\.forEach/);
});

test("Memoh decision UI uses mobile-friendly touch layout", () => {
  assert.match(css, /\.memoh-choice/);
  assert.match(css, /#memoh-tool-approvals \.tile/);
});

test("service worker pre-cache follows the app script cache-busting version", () => {
  const script = html.match(/src="(app\.js\?v=\d+)"/)?.[1];
  assert.ok(script, "index.html must declare a versioned app.js URL");
  assert.ok(sw.includes("./" + script), "service worker must pre-cache the same app.js URL");
  assert.ok(sw.includes('"./core/model-runtime.js"'));
  assert.ok(sw.includes('"./core/capability-registry.js"'));
  assert.ok(sw.includes('"./core/task-orchestrator.js"'));
  assert.ok(sw.includes('"./core/memory-store.js"'));
});

test("Memoh connection and bot changes invalidate stale asynchronous responses", () => {
  assert.match(app, /let memohConnectionEpoch = 0/);
  assert.match(app, /memohConnectionEpoch\+\+/);
  assert.match(app, /memohBotSelection\+\+/);
  assert.match(app, /selection !== memohBotSelection \|\| memohBots\.value !== botId/);
  assert.match(app, /memohSocket !== socket/);
});

test("Memoh decision prompts expose accessible regions and labeled questions", () => {
  assert.match(html, /aria-label="Pending agent decisions"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(app, /group\.setAttribute\("aria-label", question\.text/);
  assert.match(app, /label\.htmlFor = input\.id/);
});

test("Memoh disconnect clears the password field as well as the session token", () => {
  assert.match(app, /memohPasswordInput\.value = ""/);
  assert.match(app, /sessionStorage\.removeItem\(memohTokenKey\)/);
});

test("Memoh request guards initialize before restoring a saved connection", () => {
  const declaration = app.indexOf("let memohConnectionEpoch = 0");
  const restore = app.indexOf("loadMemohBots().catch");
  assert.ok(declaration >= 0 && restore >= 0 && declaration < restore);
});

test("Memoh background task updates are rendered in the conversation", () => {
  assert.match(app, /const background = message\.background_task/);
  assert.match(app, /memohBackgroundNodes\.get\(key\)/);
  assert.match(app, /background\.output_tail \|\| background\.tail \|\| background\.chunk/);
});

test("local AI loads a pinned WebLLM release and a catalogued Qwen model ID", () => {
  assert.ok(verifiedModule.includes("version: " + String.fromCharCode(34) + "0.2.89" + String.fromCharCode(34)));
  assert.match(verifiedModule, /upstreamCommit: "[a-f0-9]{40}"/);
  assert.match(app, /loadVerifiedWebLLM/);
  assert.match(app, /Qwen2\.5-0\.5B-Instruct-q4f16_1-MLC/);
});

test("the current Memoh conversation can be reconnected after a socket closes", () => {
  assert.match(html, /id="memoh-reconnect"/);
  assert.match(app, /memohReconnect\?\.addEventListener\("click"/);
  assert.match(app, /memohReconnect\.disabled = !memohCurrentSession/);
});

test("Memoh chat prevents overlapping runs and re-enables input after terminal run events", () => {
  assert.match(app, /let memohRunActive = false/);
  assert.match(app, /memohSend\.disabled = !enabled \|\| !memohCurrentSession \|\| !safe \|\| memohRunActive/);
  assert.match(app, /memohRunActive = true;/);
  assert.match(app, /setMemohChatEnabled\(true\)/);
  assert.match(app, /memohRunActive = false; memohRunBubble = null; memohAbort\.disabled = true; setMemohChatEnabled\(true\)/);
  assert.match(app, /Message could not be sent:/);
});


test("hosted Memoh API base paths such as /api are preserved for REST and WebSocket URLs", () => {
  assert.ok(html.includes('value="https://app.memoh.net/api"'));
  assert.ok(app.includes("const normalized = url.origin + url.pathname.replace("));
  assert.ok(app.includes("const apiPath = wsBase.pathname.replace("));
  assert.ok(!app.includes('url.pathname && url.pathname !== "/"'));
});

test("the per-bot external-tool approval attestation resets on bot switch and disconnect", () => {
  assert.ok(app.includes('if (memohSafeMode) memohSafeMode.checked = false;'));
  assert.ok(app.includes('// A safety attestation applies only to the bot the user reviewed.'));
  assert.ok(app.includes('function clearMemohConnection(message = "Disconnected.")'));
});


test("an expired Memoh session clears the tab token and disconnects the UI", () => {
  assert.ok(app.includes('response.status === 401 &&'));
  assert.ok(app.includes('sessionStorage.getItem(memohTokenKey) === token'));
  assert.ok(app.includes('sessionStorage.getItem(memohBaseKey) === base'));
  assert.ok(app.includes('clearMemohConnection("Memoh session expired. Sign in again.")'));
});


test("a stale unauthorized response cannot clear a newer Memoh login", () => {
  assert.ok(app.includes('sessionStorage.getItem(memohTokenKey) === token'));
  assert.ok(app.includes('sessionStorage.getItem(memohBaseKey) === base'));
  assert.ok(app.includes('// A delayed 401 from an old request must not disconnect a newer login.'));
});


test("Memoh message submission enforces the safety attestation and single active run", () => {
  assert.match(app, /if \(!memohSafeMode\?\.checked\) \{/);
  assert.match(app, /if \(memohRunActive\) \{/);
  assert.match(app, /A run is already active/);
  assert.match(app, /memohSocket\.send\(JSON\.stringify\(\{ type: "message"/);
  assert.ok(app.indexOf('memohSocket.send(JSON.stringify({ type: "message"') < app.indexOf('memohBubble("user", text);'));
});


test("Memoh HTTP requests omit ambient cookies and reject redirects", () => {
  assert.match(app, /credentials: "omit"/);
  assert.match(app, /redirect: "error"/);
});


test("the approvals center reflects pending Memoh decisions and links to their controls", () => {
  assert.match(html, /id="approval-count"/);
  assert.match(html, /id="approval-summary"/);
  assert.match(html, /id="review-agent-approvals"/);
  assert.match(app, /function refreshApprovalCenter\(\)/);
  assert.match(app, /const count = memohApprovalNodes\.size/);
  assert.match(app, /new MutationObserver\(refreshApprovalCenter\)/);
  assert.match(app, /data-view="tools"/);
});


test("local model checks for a usable WebGPU adapter before downloading", () => {
  assert.match(app, /await navigator\.gpu\.requestAdapter\(\)/);
  assert.match(app, /could not create a WebGPU adapter/i);
});

test("local chat streams through the provider-neutral runtime and exposes a stop-generation control", () => {
  assert.match(html, /id="stop-local-generation"/);
  assert.match(app, /modelRuntime\.register\(\{/);
  assert.match(app, /id: "local\.webgpu"/);
  assert.match(app, /stream:true/);
  assert.match(app, /for await\s*\(const chunk of stream\)/);
  assert.match(app, /engine\.interruptGenerate\(\)/);
  assert.match(app, /modelRuntime\.generate\(/);
  assert.match(app, /localGenerationActive/);
});


test("local chat prepares bounded memory and history through registered capabilities", () => {
  assert.ok(app.includes('import { createBrowserCoreCapabilities } from "./core/browser-capabilities.js";'));
  assert.ok(app.includes('createBrowserCoreCapabilities({memoryStore,notesKey,chatKey'));
  assert.ok(browserCapabilities.includes('id:"memory.notes.read"'));
  assert.ok(browserCapabilities.includes('notes.map(n=>"- "+n).join("\\n").slice(0,max)'));
  assert.ok(app.includes('maxCharacters:1600'));
  assert.ok(browserCapabilities.includes('id:"conversation.history.read"'));
  assert.ok(browserCapabilities.includes('saved.slice(-limit)'));
  assert.ok(app.includes('maxMessageCharacters:1000'));
  assert.ok(app.includes('taskOrchestrator.run({'));
  assert.ok(app.includes('messages:[{role:"system",content:system},...recentHistory]'));
  assert.ok(app.includes('preferredExecution:usePocketPal?["user-hosted"]:["local"]'));
});


test("Memoh browser bootstrap displays its development-only credential warning", () => {
  assert.match(html, /Direct browser mode is development-only/);
  assert.match(html, /secure server-side mode encrypts the Memoh token per Access user/);
  assert.match(html, /relays live chat through a short-lived one-time ticket/);
  assert.match(html, /The browser never receives the Memoh token/);
});


test("Memoh Apps link uses the configured server origin", () => {
  assert.ok(html.includes('id="memoh-apps-link"'));
  assert.ok(app.includes('new URL("/", base).href'));
  assert.ok(app.includes('memohAppsLink.removeAttribute("href")'));
  assert.ok(app.includes('item.tool_discovery_error'));
  assert.ok(app.includes('url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)'));
  assert.match(html, /<a id="memoh-apps-link" class="launch-button" aria-disabled="true">/);
});


test("on-device inference runs in a module worker rather than blocking the chat UI", () => {
  assert.match(app, /CreateWebWorkerMLCEngine/);
  assert.match(app, /new Worker\("\.\/model-worker\.js",\{type:"module"/);
  assert.match(app, /modelWorker\.terminate\(\)/);
  assert.match(workerSource, /WebWorkerMLCEngineHandler/);
  assert.match(sw, /\.\/model-worker\.js/);
});


test("local model can be unloaded to release device GPU memory", () => {
  assert.match(html, /id="unload-model"/);
  assert.match(app, /unloadModelAndTerminate\(\{engine,worker:modelWorker\}\)/);
  assert.match(app, /modelWorker\.terminate\(\)/);
  assert.match(app, /GPU memory has been released/);
  assert.match(app, /AI NOT LOADED/);
});


test("the model load control is disabled once the model is ready", () => {
  assert.match(app, /\$\("#load-model"\)\.disabled=true/);
  assert.match(app, /\$\("#load-model"\)\.disabled=false/);
});


test("CI checks the dedicated module worker and declares JavaScript modules explicitly", () => {
  assert.equal(packageJson.type, "module");
  assert.match(packageJson.scripts.test, /node --check model-worker\.js/);
});


test("local inference offers a lower-memory phone model and a higher-capability alternative", () => {
  assert.match(html, /id="local-model-choice"/);
  assert.match(html, /SmolLM2-360M-Instruct-q4f16_1-MLC/);
  assert.match(html, /Qwen2\.5-0\.5B-Instruct-q4f16_1-MLC/);
  assert.match(app, /vram:376\.06/);
  assert.match(app, /vram:944\.62/);
  assert.match(app, /adapter\.features\.has\(model\.feature\)/);
  assert.match(app, /browser may have run out of memory/);
});


test("the main chat provides a direct route to connect the full-featured Memoh agent", () => {
  assert.match(html, /id="open-memoh-setup"/);
  assert.match(app, /open-memoh-setup/);
  assert.match(app, /data-view=tools/);
});


test("local model preflight does not reject devices using an arbitrary GPU buffer threshold", () => {
  assert.doesNotMatch(app, /maxStorageBufferBindingSize/);
  assert.match(app, /adapter\.features\.has\(model\.feature\)/);
});


test("main chat button reflects whether a Memoh agent is connected in this tab", () => {
  assert.match(app, /function syncMemohLaunchButton\(\)/);
  assert.match(app, /Open connected Memoh agent/);
  assert.match(app, /syncMemohLaunchButton\(\)/);
});


test("the background Worker has a reproducible Wrangler configuration", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /main\s*=\s*"src\/worker\.js"/);
  assert.match(config, /name\s*=\s*"FREEDOM_STATE"/);
  assert.match(config, /class_name\s*=\s*"FreedomState"/);
  assert.match(config, /new_sqlite_classes\s*=\s*\["FreedomState"\]/);
  assert.match(config, /\*\/5 \* \* \* \*/);
  assert.match(packageJson.scripts["worker:dev"], /backend\/wrangler\.toml/);
  assert.match(packageJson.scripts["worker:deploy"], /backend\/wrangler\.toml/);
});


test("manual deployment workflow uses the explicit backend config and pinned PWA origin", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-agent.yml", import.meta.url), "utf8");
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_dispatch/);
  assert.doesNotMatch(workflow, /vars\.FREEDOM_APP_ORIGIN/);
  assert.doesNotMatch(workflow, /Missing FREEDOM_APP_ORIGIN repository variable/);
  assert.match(config, /workers_dev\s*=\s*true/);
  assert.match(config, /FREEDOM_APP_ORIGIN\s*=\s*"https:\/\/nappyhammer\.github\.io"/);
  assert.match(workflow, /--config backend\/wrangler\.toml/);
  assert.match(workflow, /vars\.CF_ACCESS_TEAM_DOMAIN/);
  assert.match(workflow, /vars\.CF_ACCESS_AUD/);
  assert.match(workflow, /vars\.FIREBASE_PROJECT_ID/);
  assert.match(workflow, /vars\.FIREBASE_ALLOWED_EMAILS/);
  assert.match(workflow, /secrets\.FREEDOM_ENCRYPTION_KEY/);
  assert.match(workflow, /vars\.MEMOH_API_BASE_URL/);
  assert.match(workflow, /secret put FREEDOM_ENCRYPTION_KEY/);
  assert.match(workflow, /FREEDOM_ENCRYPTION_KEY must be canonical base64/);
  assert.match(workflow, /CF_ACCESS_TEAM_DOMAIN:\$CF_ACCESS_TEAM_DOMAIN/);
  assert.match(workflow, /CF_ACCESS_AUD:\$CF_ACCESS_AUD/);
  assert.doesNotMatch(workflow, /FREEDOM_API_TOKEN/);
  assert.doesNotMatch(workflow, /wrangler deploy\s*$/m);
});


test("audit panel loads account-scoped events and renders them as text", () => {
  assert.match(html, /id="freedom-load-audit"/);
  assert.match(html, /id="freedom-audit-list"/);
  assert.match(app, /freedomWorkerRequest\("\/audit"\)/);
  assert.match(app, /freedomAuditList\.textContent/);
  assert.doesNotMatch(app, /freedomAuditList\.innerHTML/);
});

test("task data deletion is Access-only, confirmed, and clearly scoped", () => {
  assert.match(html, /id="freedom-delete-task-data"/);
  assert.match(app, /window\.confirm\("Delete all Project Freedom server data for this Cloudflare Access account/);
  assert.match(app, /freedomWorkerRequest\("\/account\/data", \{ method: "DELETE" \}\)/);
  assert.match(app, /saved Memoh session were deleted/);
  assert.match(app, /clearMemohConnection\("Project Freedom account data deleted/);
  assert.match(app, /freedomDeleteTaskData\.disabled = !Boolean\(freedomUseAccess\?\.checked\)/);
});

test("Cloudflare Access mode has a user-clicked login path and credentialed requests", () => {
  assert.match(html, /id="freedom-use-access"/);
  assert.match(html, /id="freedom-access-login"/);
  assert.match(app, /\/cdn-cgi\/access\/login/);
  assert.match(app, /window\.open\(base \+ "\/cdn-cgi\/access\/login", "_blank", "noopener,noreferrer"\)/);
  assert.match(app, /credentials: useAccess \? "include" : "omit"/);
  assert.match(app, /freedomTokenInput\.disabled = Boolean\(freedomUseAccess\?\.checked\)/);
});

test("local planner only drafts Access-scoped action proposals and never executes them", () => {
  assert.match(html, /id="freedom-plan-request"/);
  assert.match(html, /id="freedom-draft-plan"/);
  assert.match(app, /async function draftLocalActionPlan/);
  assert.match(app, /engine\.chat\.completions\.create/);
  assert.match(app, /planning-only/);
  assert.match(app, /if \(!freedomUseAccess\?\.checked\)/);
  assert.match(app, /freedomWorkerRequest\("\/actions"/);
  assert.match(app, /Nothing has been executed/);
  assert.match(app, /const toolRisks =/);
  assert.match(app, /proposal\.scopes\[0\] !== proposal\.tool/);
  assert.match(app, /failures\.length/);
  assert.match(app, /localPlanningActive/);
});

test("typed action proposals are reviewable and cancellation is available before execution", () => {
  assert.match(html, /id="freedom-load-actions"/);
  assert.match(html, /id="freedom-action-list"/);
  assert.match(app, /freedomWorkerRequest\("\/actions"/);
  assert.match(app, /Review and approve/);
  assert.match(app, /window\.confirm\(/);
  assert.match(app, /Parameters: " \+ JSON\.stringify\(action\.parameters/);
  assert.match(app, /does not execute the action/);
  assert.match(app, /\/actions\/" \+ encodeURIComponent\(action\.id\) \+ "\/cancel/);
  assert.match(app, /Approved and waiting for an executor/);
});

test("background task queue UI is explicit about its prototype-only approval semantics", () => {
  assert.match(html, /freedom-task-list/);
  assert.match(app, /Run locally on this iPhone/);
  assert.match(app, /runFreedomTask\(task\.id, run\)/);
  assert.match(app, /No external tools are available to the local runner/);
  assert.match(app, /credentials: useAccess \? "include" : "omit"/);
  assert.match(app, /headers\.Authorization = "Bearer " \+ freedomApiToken/);
  assert.match(app, /cache: "no-store"/);
  assert.match(app, /freedomApiToken = ""/);
  assert.match(html, /id="freedom-use-access"/);
  assert.match(html, /shared-token mode is isolated prototype testing only/);
});


test("approved background tasks can run locally only with the loaded on-device model", () => {
  assert.match(app, /async function runFreedomTask\(taskId, button\)/);
  assert.match(app, /if \(!engine\)/);
  assert.match(app, /\/claim/);
  assert.match(app, /\/complete/);
  assert.match(app, /\/fail/);
  assert.match(app, /You do not have web access, external tools/);
  assert.match(app, /localTaskActive/);
  assert.match(html, /Approved text tasks can be run by the local model on this iPhone while the app is open/);
});

test("local task runner renews leases, stops on cancellation, and invalidates its renewal timer", () => {
  assert.ok(app.includes("/renew"));
  assert.ok(app.includes("setInterval(() => {"));
  assert.ok(app.includes("activeLocalTaskId === task.id"));
  assert.ok(app.includes("await engine?.interruptGenerate()"));
  assert.ok(app.includes('if (localTaskCancelled) throw new Error("Task was cancelled.")'));
  assert.ok(app.includes("clearInterval(freedomLeaseRenewalTimer)"));
});


test("saved local chat history is restored safely after an app reload", () => {
  assert.ok(app.includes("function restoreChat()"));
  assert.ok(app.includes('runCorePlan([{id:"history",capabilityId:"conversation.history.read"'));
  assert.ok(browserCapabilities.includes('.filter(m=>m&&["user","assistant"].includes(m.role)'));
  assert.ok(app.includes("restoreChat();"));
  assert.ok(app.includes("for(const message of history)addBubble(message.role,message.content,false)"));
  assert.ok(!app.includes('history=read(chatKey);history.forEach'));
  assert.ok(app.includes('addBubble("assistant","Local notes and chat history cleared.",false)'));
});


test("Access users can export their own data without exporting provider credentials", () => {
  assert.match(html, /id="freedom-export-data"/);
  assert.match(app, /freedomWorkerRequest\("\/account\/export"/);
  assert.match(app, /project-freedom-export-/);
  assert.match(app, /excludes local chat\/notes, Memoh chat history, provider credentials, and bearer tokens/);
  assert.match(app, /freedomExportData\.disabled = !Boolean\(freedomUseAccess\?\.checked\)/);
});

test("task creation reuses its idempotency key when retrying the same payload", () => {
  assert.ok(app.includes("let freedomPendingCreate = null;"));
  assert.ok(app.includes("JSON.stringify(freedomPendingCreate.payload) !== JSON.stringify(payload)"));
  assert.ok(app.includes("idempotencyKey: freedomPendingCreate.key"));
  assert.ok(app.includes("freedomPendingCreate = null;"));
});


test("secure Memoh mode uses the Access-authenticated Worker and never stores a browser token", () => {
  assert.match(html, /id="memoh-secure-bridge"/);
  assert.match(app, /freedomWorkerRequest\("\/memoh" \+ path/);
  assert.match(app, /Worker API URL must be an origin without a path/);
  assert.match(app, /freedomWorkerRequest\("\/memoh\/session"/);
  assert.match(app, /memohSecureConnected = true/);
  assert.match(app, /sessionStorage\.removeItem\(memohTokenKey\)/);
  assert.match(app, /freedomWorkerRequest\("\/memoh\/ws-ticket"/);
  assert.match(app, /Disconnect the server-side Memoh session before switching/);
});

test("secure Memoh chat uses a one-time ticket and never puts the provider token in the browser URL", () => {
  assert.match(app, /freedomWorkerRequest\("\/memoh\/ws-ticket"/);
  assert.match(app, /freedom-chat-v1/);
  assert.match(app, /freedom-auth\." \+ ticket\.ticket/);
  assert.match(app, /freedomWorkerBase\(\)\.replace/);
  assert.doesNotMatch(app, /Live chat sending is disabled in secure bridge mode/);
  assert.match(app, /restoreMemohSecureBridge\(\)/);
});

test("Memoh connected services use bot-scoped APIs and safe DOM rendering", () => {
  assert.match(html, /id="memoh-refresh-connectors"/);
  assert.match(html, /id="memoh-connectors"/);
  assert.ok(app.includes('"/bots/" + encodeURIComponent(botId) + "/connectors"'));
  assert.ok(app.includes('method: "PATCH", body: JSON.stringify({ enabled: !item.enabled })'));
  assert.ok(app.includes('{ method: "DELETE" }'));
  assert.ok(app.includes('"/reauth", { method: "POST" }'));
  assert.ok(app.includes("url.protocol !== \"https:\""));
  assert.ok(app.includes("title.textContent = item.alias || item.connector_type"));
  assert.ok(app.includes("detail.textContent = \"Status: \" + String(item.status"));
  assert.ok(!app.includes("memohConnectors.innerHTML"));
});



test("local notes and chat use the provider-neutral memory contract with legacy migration", () => {
  assert.match(app, /import \{ MemoryStore, createWebStorageMemoryAdapter \} from "\.\/core\/memory-store\.js"/);
  assert.match(app, /new MemoryStore\(\{ adapter: createWebStorageMemoryAdapter\(localStorage\) \}\)/);
  assert.match(browserCapabilities, /memoryStore\.get\(notesKey,\[\]\)/);
  assert.match(browserCapabilities, /memoryStore\.set\(chatKey,messages\)/);
  assert.match(app, /conversation\.history\.save/);
  assert.match(app, /async function migrateLegacyLocalMemory\(\)/);
  assert.match(app, /migrateLegacyMemory\(\{ storage: localStorage, memoryStore \}\)/);
  assert.match(legacyMemory, /freedom-notes-v1/);
  assert.match(legacyMemory, /freedom-chat-v1/);
  assert.match(app, /clearLegacyMemory\(localStorage\)/);
  assert.match(browserCapabilities, /memoryStore\.delete\(notesKey\)/);
});
