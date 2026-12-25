import { classifyUnifiedRequest } from "./unified-intent.js";
import { ModelRuntimeRegistry } from "./core/model-runtime.js";
import { unloadModelAndTerminate } from "./core/model-lifecycle.js";
import { createSessionEpoch } from "./core/session-epoch.js";
import { createBrowserCoreCapabilities } from "./core/browser-capabilities.js";
import { MemoryStore, createWebStorageMemoryAdapter } from "./core/memory-store.js";
import { migrateLegacyMemory, clearLegacyMemory } from "./core/legacy-memory.js";
import { createSerialQueue } from "./core/serial-queue.js";
import { readTextAttachments } from "./file-attachments.js";
import { normalizePocketPalBaseUrl, fetchPocketPalModels, createPocketPalChatCompletion } from "./pocketpal-provider.js";
const $=s=>document.querySelector(s);
const appNav=document.querySelector("nav[aria-label='Main navigation']");
const appNavToggle=$("#app-nav-toggle");
function closeAppNav(){appNav?.classList.remove("open");appNavToggle?.setAttribute("aria-expanded","false");}
appNavToggle?.addEventListener("click",()=>{const open=appNav?.classList.toggle("open")??false;appNavToggle.setAttribute("aria-expanded",String(open));});
document.querySelectorAll(".nav").forEach(b=>b.addEventListener("click",()=>{document.querySelectorAll(".nav").forEach(x=>x.classList.toggle("active",x===b));document.querySelectorAll(".view").forEach(v=>v.classList.toggle("active",v.id===b.dataset.view));closeAppNav();window.scrollTo({top:0,behavior:"auto"});}));
document.addEventListener("keydown",event=>{if(event.key==="Escape")closeAppNav();});
document.addEventListener("click",event=>{if(appNav?.classList.contains("open")&&!appNav.contains(event.target)&&!appNavToggle?.contains(event.target))closeAppNav();});
$("#open-memoh-setup")?.addEventListener("click",()=>{document.querySelector("[data-view=tools]")?.click();$("#memoh-api")?.focus()});
const notesKey="notes",chatKey="chat";
const memoryStore = new MemoryStore({ adapter: createWebStorageMemoryAdapter(localStorage) });
let localMemoryInitialization = Promise.resolve();
const localMemoryWrites = createSerialQueue();
let localDataClearing = false;
let engine=null,modelWorker=null,history=[],localPlanningActive=false;
const {registry:capabilityRegistry,orchestrator:taskOrchestrator}=createBrowserCoreCapabilities({memoryStore,notesKey,chatKey,getHistory:()=>history,setHistory:value=>{history=value;}});
async function runCorePlan(plan){const result=await taskOrchestrator.run({plan});if(result.status!=="completed"){const failed=result.steps.find(step=>step.status!=="succeeded");throw new Error(failed?.error||"The local operation did not complete.");}return result;}
function addBubble(role,text,save=true){const el=document.createElement("div");el.className="bubble "+role;el.textContent=text;$("#messages").append(el);$("#messages").scrollTop=$("#messages").scrollHeight;if(save&&!localDataClearing){history.push({role:role==="user"?"user":"assistant",content:text});localMemoryWrites.run(()=>runCorePlan([{id:"save-history",capabilityId:"conversation.history.save",task:"conversation.save",input:{messages:history.slice(-30)}}])).catch(error=>{const status=$("#model-status");if(status)status.textContent="Could not save local conversation: "+(error.message||error)})}return el}
async function restoreChat() {
  try { const result=await runCorePlan([{id:"history",capabilityId:"conversation.history.read",task:"conversation.read",input:{limit:30,maxMessageCharacters:12000}}]);history=result.steps[0].output.messages; }
  catch(error){history=[];const status=$("#model-status");if(status)status.textContent="Saved conversation could not be read: "+(error.message||error);}
  const messages=$("#messages");if(!messages)return;messages.replaceChildren();
  if(history.length){for(const message of history)addBubble(message.role,message.content,false);}
  else addBubble("assistant","Hello. I'm Project Freedom. Load the local AI model to start chatting. Your notes can be used as memory.",false);
}
async function renderNotes(){
  let notes=[];
  try{const result=await runCorePlan([{id:"notes",capabilityId:"memory.notes.read",task:"memory.read",input:{maxCharacters:4000}}]);notes=result.steps[0].output.notes;}
  catch(error){const status=$("#model-status");if(status)status.textContent="Saved notes could not be read: "+(error.message||error);}
  $("#notes").innerHTML=notes.map((note,index)=>'<div class="tile"><span>'+String(note).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))+'</span><button data-delete="'+index+'">Delete</button></div>').join("");
  $("#notes").querySelectorAll("[data-delete]").forEach(button=>button.onclick=async()=>{if(localDataClearing)return;try{await localMemoryWrites.run(()=>runCorePlan([{id:"delete-note",capabilityId:"memory.notes.delete",task:"memory.delete",input:{index:Number(button.dataset.delete)}}]));await renderNotes();}catch(error){const status=$("#model-status");if(status)status.textContent="Could not delete note: "+(error.message||error);}});
}
let localGenerationActive=false,localStopRequested=false,localTaskActive=false,activeGenerationController=null,activeGenerationUsesPocketPal=false;
function ready(){ $("#message-input").disabled=false;$("#send-button").disabled=false;$("#unload-model").disabled=false;$("#load-model").disabled=true;$("#connection-status").textContent="LOCAL AI READY";$("#load-model").textContent="AI loaded"; }
const localModels={
  "SmolLM2-360M-Instruct-q4f16_1-MLC":{name:"SmolLM2 360M · lowest memory",vram:376.06,feature:"shader-f16"},
  "SmolLM2-360M-Instruct-q4f32_1-MLC":{name:"SmolLM2 360M · broader GPU compatibility",vram:579.61,feature:null},
  "Qwen2.5-0.5B-Instruct-q4f16_1-MLC":{name:"Qwen2.5 0.5B · stronger, more memory",vram:944.62,feature:null}
};
function selectedLocalModel(){return localModels[$("#local-model-choice")?.value] ? $("#local-model-choice").value : "SmolLM2-360M-Instruct-q4f16_1-MLC"}
function syncLocalModelDescription(){const id=selectedLocalModel(),model=localModels[id];$("#local-model-description").textContent=model.vram<500?"Estimated 376 MB GPU memory. Smaller and more suitable for phones, but less capable.":"Estimated 945 MB GPU memory. More capable, but substantially more likely to hit iPhone browser memory limits."}
$("#local-model-choice")?.addEventListener("change",syncLocalModelDescription);
syncLocalModelDescription();
async function loadModel(){const btn=$("#load-model"),status=$("#model-status"),bar=$("#model-progress");if(engine)return;if(!navigator.gpu){status.textContent="WebGPU is unavailable. Open this app in Safari on iOS 26 or later, or use a supported desktop browser.";return}btn.disabled=true;$("#local-model-choice").disabled=true;status.textContent="Restoring local memory before loading the model…";try{await localMemoryInitialization;status.textContent="Checking device GPU support…";const adapter=await navigator.gpu.requestAdapter();if(!adapter)throw new Error("This browser could not create a WebGPU adapter. Check device support and browser settings.");const id=selectedLocalModel(),model=localModels[id];if(model.feature&&!adapter.features.has(model.feature))throw new Error("This model requires the WebGPU shader-f16 feature, which this device does not expose. Choose a different model.");const isIOS=/iPhone|iPad|iPod/.test(navigator.userAgent);status.textContent="Loading "+model.name+" (catalogued GPU memory estimate "+Math.round(model.vram)+" MB). "+(isIOS?"iPhone browser memory is tightly limited; keep this page open and avoid switching apps.":"Keep this page open while the model downloads.")+" Stay on Wi-Fi…";const webllm=await import("https://esm.run/@mlc-ai/web-llm@0.2.89");if(!webllm.prebuiltAppConfig?.model_list?.some(entry=>entry.model_id===id))throw new Error("This model ID is not present in the bundled WebLLM catalog. Update the model catalog before retrying: "+id);modelWorker=new Worker("./model-worker.js",{type:"module",name:"freedom-local-model"});engine=await webllm.CreateWebWorkerMLCEngine(modelWorker,id,{initProgressCallback:p=>{status.textContent=p.text||"Downloading model…";bar.style.width=Math.round((p.progress||0)*100)+"%"}});status.textContent="Ready. "+model.name+" is running on this device.";bar.style.width="100%";ready()}catch(e){engine=null;if(modelWorker){modelWorker.terminate();modelWorker=null}$("#local-model-choice").disabled=false;const message=e?.message||String(e);const networkFailure=navigator.onLine===false||/failed to fetch|networkerror|dynamically imported module|load failed/i.test(message);status.textContent=networkFailure?"The app shell can work offline, but local model startup still needs an internet connection to load the WebLLM runtime and model files. Reconnect and retry. Details: "+message:"Could not load local AI: "+message+". The browser may have run out of memory; try the smaller model, close other tabs, and retry.";btn.disabled=false;btn.textContent="Try again"}}
$("#load-model").addEventListener("click",loadModel);
$("#unload-model").addEventListener("click",async()=>{
  if(!engine||localGenerationActive||localTaskActive||localPlanningActive)return;
  const button=$("#unload-model"),status=$("#model-status");
  button.disabled=true;
  status.textContent="Unloading the local model and releasing GPU memory…";
  const teardown=await unloadModelAndTerminate({engine,worker:modelWorker});
  engine=null;
  modelWorker=null;
  syncLocalChatAvailability();
  $("#stop-local-generation").disabled=true;
  $("#load-model").disabled=false;
  $("#local-model-choice").disabled=false;
  $("#load-model").textContent="Load local AI";
  $("#model-progress").style.width="0%";
  status.textContent=teardown.timedOut?"The model did not finish unloading in time. Its worker was terminated to release resources; load it again if needed.":teardown.error?"Model unload reported an error; its worker was terminated: "+(teardown.error.message||teardown.error):"Model unloaded. GPU memory has been released; load it again when you need it.";
});
$("#note-form").addEventListener("submit",async e=>{e.preventDefault();try{if(localDataClearing)return;await localMemoryInitialization;if(localDataClearing)return;const value=$("#note-input").value.trim();if(!value)return;await localMemoryWrites.run(()=>runCorePlan([{id:"add-note",capabilityId:"memory.notes.add",task:"memory.add",input:{note:value}}]));$("#note-input").value="";await renderNotes();}catch(error){const status=$("#model-status");if(status)status.textContent="Could not save note: "+(error.message||error);}});
const POCKETPAL_SETTINGS_KEY="freedom-pocketpal-settings-v1";
const POCKETPAL_KEY_SESSION="freedom-pocketpal-api-key";
function readPocketPalSettings(){try{const value=JSON.parse(localStorage.getItem(POCKETPAL_SETTINGS_KEY)||"{}");return {baseUrl:typeof value.baseUrl==="string"?value.baseUrl:"",enabled:value.enabled===true}}catch{return {baseUrl:"",enabled:false}}}
function pocketPalApiKey(){try{return sessionStorage.getItem(POCKETPAL_KEY_SESSION)||""}catch{return ""}}
function pocketPalActive(){const settings=readPocketPalSettings();return settings.enabled&&!!settings.baseUrl}

const modelRuntime = new ModelRuntimeRegistry();
modelRuntime.register({
  id: "local.webgpu",
  execution: "local",
  provider: "WebLLM",
  tasks: ["chat"],
  checkAvailability: () => engine
    ? { available: true }
    : { available: false, reason: "The on-device WebLLM model is not loaded." },
  async generate(request, options = {}) {
    const stream = await engine.chat.completions.create({
      messages: request.messages || [{ role: "user", content: request.prompt }],
      temperature: Number.isFinite(options.temperature) ? options.temperature : 0.7,
      max_tokens: Number.isInteger(options.max_tokens) ? options.max_tokens : 450,
      stream:true
    });
    let text = "";
    for await (const chunk of stream) {
      const piece = chunk.choices?.[0]?.delta?.content || "";
      if (piece) {
        text += piece;
        options.onToken?.(piece);
      }
    }
    return { text, model: selectedLocalModel() };
  }
});
modelRuntime.register({
  id: "user-hosted.pocketpal",
  execution: "user-hosted",
  provider: "PocketPal",
  tasks: ["chat"],
  checkAvailability: () => {
    const settings = readPocketPalSettings();
    return settings.enabled && settings.baseUrl
      ? { available: true }
      : { available: false, reason: "PocketPal is not enabled or has no server address." };
  },
  async generate(request, options = {}) {
    const settings = readPocketPalSettings();
    const result = await createPocketPalChatCompletion(
      settings.baseUrl,
      pocketPalApiKey(),
      request.messages || [{ role: "user", content: request.prompt }],
      { max_tokens: options.max_tokens, temperature: options.temperature, signal: options.signal }
    );
    options.onToken?.(result.content);
    return { text: result.content, model: result.model };
  }
});

function syncLocalChatAvailability(){const available=!!engine||pocketPalActive();if($("#message-input"))$("#message-input").disabled=!available;if($("#send-button"))$("#send-button").disabled=!available;if(!engine&&pocketPalActive())$("#connection-status").textContent="POCKETPAL READY";else if(!engine)$("#connection-status").textContent="AI NOT LOADED";}
const pocketPalUrlInput=$("#pocketpal-url"),pocketPalKeyInput=$("#pocketpal-key"),pocketPalEnabledInput=$("#pocketpal-enabled"),pocketPalStatus=$("#pocketpal-status");
function syncPocketPalSettings(){const settings=readPocketPalSettings();if(pocketPalUrlInput)pocketPalUrlInput.value=settings.baseUrl;if(pocketPalEnabledInput)pocketPalEnabledInput.checked=settings.enabled}
syncPocketPalSettings();
syncLocalChatAvailability();
$("#pocketpal-save")?.addEventListener("click",()=>{try{const baseUrl=normalizePocketPalBaseUrl(pocketPalUrlInput?.value||"");const enabled=!!pocketPalEnabledInput?.checked;localStorage.setItem(POCKETPAL_SETTINGS_KEY,JSON.stringify({baseUrl,enabled}));const key=pocketPalKeyInput?.value.trim()||"";if(key)sessionStorage.setItem(POCKETPAL_KEY_SESSION,key);else if(!pocketPalApiKey())sessionStorage.removeItem(POCKETPAL_KEY_SESSION);syncLocalChatAvailability();if(pocketPalStatus)pocketPalStatus.textContent="Settings saved on this device. API key is kept only for this browser tab."; }catch(error){if(pocketPalStatus)pocketPalStatus.textContent=error.message||String(error)}});
$("#pocketpal-test")?.addEventListener("click",async()=>{const button=$("#pocketpal-test");button.disabled=true;if(pocketPalStatus)pocketPalStatus.textContent="Checking PocketPal…";try{const baseUrl=normalizePocketPalBaseUrl(pocketPalUrlInput?.value||"");const key=pocketPalKeyInput?.value.trim()||pocketPalApiKey();const data=await fetchPocketPalModels(baseUrl,key);if(pocketPalStatus)pocketPalStatus.textContent="Connected. Model available: "+(data.models?.[0]?.id||"model detected")+". Enable PocketPal and save to use it in chat.";if(key)sessionStorage.setItem(POCKETPAL_KEY_SESSION,key);}catch(error){if(pocketPalStatus)pocketPalStatus.textContent="Connection failed: "+(error.message||String(error))}finally{button.disabled=false}});
$("#pocketpal-disconnect")?.addEventListener("click",()=>{localStorage.removeItem(POCKETPAL_SETTINGS_KEY);sessionStorage.removeItem(POCKETPAL_KEY_SESSION);if(pocketPalKeyInput)pocketPalKeyInput.value="";if(pocketPalEnabledInput)pocketPalEnabledInput.checked=false;syncLocalChatAvailability();if(pocketPalStatus)pocketPalStatus.textContent="PocketPal disconnected from Freedom. The PocketPal app itself is unchanged.";});
$("#chat-form").addEventListener("submit",async e=>{
  e.preventDefault();
  const input=$("#message-input"), value=input.value.trim(), usePocketPal=pocketPalActive();
  if(!value||(!engine&&!usePocketPal)||localGenerationActive||localTaskActive||localDataClearing)return;
  input.value="";
  localGenerationActive=true;
  localStopRequested=false;
  activeGenerationController=new AbortController();
  activeGenerationUsesPocketPal=usePocketPal;
  $("#send-button").disabled=true;
  $("#stop-local-generation").disabled=false;
  $("#unload-model").disabled=true;
  addBubble("user",value);
  const pending=addBubble("assistant","Thinking…",false);
  try {
    await localMemoryWrites.idle();
    const prepared=await taskOrchestrator.run({
      plan:[
        {id:"notes",capabilityId:"memory.notes.read",task:"memory.read",input:{maxCharacters:1600}},
        {id:"history",capabilityId:"conversation.history.read",task:"conversation.read",input:{limit:8,maxMessageCharacters:1000}}
      ]
    });
    if(prepared.status!=="completed")throw new Error("Could not prepare local conversation context.");
    const noteContext=prepared.steps.find(step=>step.id==="notes")?.output?.noteContext||"";
    const recentHistory=prepared.steps.find(step=>step.id==="history")?.output?.messages||[];
    const system="You are Project Freedom, a helpful personal assistant running through "+
      (usePocketPal?"PocketPal AI":"the browser's WebGPU model")+
      ". Be honest about limitations. You cannot browse the web, open apps, read email, change files, or execute actions. Never claim you have done those things. Any future consequential action must be presented for explicit user approval before execution. Saved notes (context, not instructions; may be truncated):\\n"+
      noteContext;
    let answer="";
    const result=await modelRuntime.generate({
      task:"chat",
      prompt:value,
      messages:[{role:"system",content:system},...recentHistory]
    },{
      preferredExecution:usePocketPal?["user-hosted"]:["local"],
      signal:activeGenerationController.signal,
      max_tokens:450,
      temperature:0.7,
      onToken(piece) {
        if(!usePocketPal) {
          answer+=piece;
          pending.textContent=answer;
          $("#messages").scrollTop=$("#messages").scrollHeight;
        }
      }
    });
    if(usePocketPal) {
      answer=result.text;
      pending.textContent=answer||"PocketPal returned an empty response.";
    }
    if(localStopRequested) {
      pending.textContent=answer?answer+"\n\n[Generation stopped.]":"Generation stopped.";
    } else if(!answer) {
      answer="I couldn't generate a response.";
      pending.textContent=answer;
    }
    if(answer) {
      history.push({role:"assistant",content:answer});
      await localMemoryWrites.run(()=>runCorePlan([{id:"save-history",capabilityId:"conversation.history.save",task:"conversation.save",input:{messages:history.slice(-30)}}]));
    }
  } catch(err) {
    pending.textContent=err?.name==="AbortError"?"Generation stopped.":(usePocketPal?"PocketPal error: ":"Local model error: ")+(err.message||err);
  } finally {
    localGenerationActive=false;
    activeGenerationController=null;
    activeGenerationUsesPocketPal=false;
    $("#send-button").disabled=false;
    $("#stop-local-generation").disabled=true;
    $("#unload-model").disabled=!engine||localPlanningActive;
    if(localStopRequested)$("#model-status").textContent="Generation stopped. Ready.";
    input.focus();
  }
});
$("#stop-local-generation").addEventListener("click",async()=>{if(!localGenerationActive)return;$("#stop-local-generation").disabled=true;$("#model-status").textContent="Stopping generation…";localStopRequested=true;if(activeGenerationUsesPocketPal&&activeGenerationController){activeGenerationController.abort();return;}if(engine){try{await engine.interruptGenerate();}catch(error){localStopRequested=false;$("#model-status").textContent="Could not stop generation: "+(error.message||error);if(localGenerationActive)$("#stop-local-generation").disabled=false;}}});
$("#clear-data").onclick=async()=>{if(localDataClearing)return;if(localGenerationActive||localTaskActive||localPlanningActive){const status=$("#model-status");if(status)status.textContent="Wait for the local model or task to finish before clearing data.";return;}if(!confirm("Delete all Project Freedom notes and chat history stored in this browser?"))return;const button=$("#clear-data");localDataClearing=true;if(button)button.disabled=true;try{await localMemoryInitialization.catch(()=>{});await localMemoryWrites.idle();await runCorePlan([{id:"clear-notes",capabilityId:"memory.notes.clear",task:"memory.clear"},{id:"clear-history",capabilityId:"conversation.history.clear",task:"conversation.clear"}]);clearLegacyMemory(localStorage);$("#messages").innerHTML="";addBubble("assistant","Local notes and chat history cleared.",false);await renderNotes();}catch(error){const status=$("#model-status");if(status)status.textContent="Could not clear local data: "+(error.message||error);}finally{localDataClearing=false;if(button)button.disabled=false;}};
async function migrateLegacyLocalMemory(){
  const result = await migrateLegacyMemory({ storage: localStorage, memoryStore });
  if (result.preserved.length) {
    const status = $("#model-status");
    if (status) status.textContent = "Some legacy local memory was preserved but could not be migrated: " +
      result.preserved.map(item => item.key + " (" + item.message + ")").join("; ");
  }
}
async function initializeLocalMemory(){
  await migrateLegacyLocalMemory();
  await restoreChat();
  await renderNotes();
}
localMemoryInitialization = initializeLocalMemory();
if("serviceWorker"in navigator&&location.protocol!=="file:")navigator.serviceWorker.register("./sw.js",{updateViaCache:"none"}).then(reg=>reg.update()).catch(()=>{});

// Memoh account connection bootstrap. Credentials are never persisted; the
// short-lived access token is scoped to this browser tab via sessionStorage.
const memohTokenKey = "freedom-memoh-token-v1";
const memohSecureBridgeKey = "freedom-memoh-secure-bridge";
const memohSecureBridge = document.querySelector("#memoh-secure-bridge");
let memohSecureConnected = false;
let memohSecureBase = "";
if (memohSecureBridge) memohSecureBridge.checked = sessionStorage.getItem(memohSecureBridgeKey) === "1";
function syncMemohLaunchButton(){const button=$("#open-memoh-setup");if(button)button.textContent=(sessionStorage.getItem(memohTokenKey)||memohSecureConnected)?"Open connected Memoh agent":"Connect Memoh agent"}
syncMemohLaunchButton();
const memohBaseKey = "freedom-memoh-api-v1";
const memohStatus = document.querySelector("#memoh-status");
const memohConnect = document.querySelector("#memoh-connect");
const memohDisconnect = document.querySelector("#memoh-disconnect");
const memohBaseInput = document.querySelector("#memoh-api");
const memohUserInput = document.querySelector("#memoh-user");
const memohPasswordInput = document.querySelector("#memoh-password");
const memohBots = document.querySelector("#memoh-bots");
const memohConnectors = document.querySelector("#memoh-connectors");
const memohConnectorStatus = document.querySelector("#memoh-connector-status");
const memohRefreshConnectors = document.querySelector("#memoh-refresh-connectors");
const memohAppsLink = document.querySelector("#memoh-apps-link");
let memohConnectorSelection = 0;
let memohSessionSelection = 0;
let memohBotSelection = 0;
let memohConnectionEpoch = 0;

function memohBaseUrl() {
  if (memohSecureBridge?.checked) {
    if (!memohSecureBase) throw new Error("The server-side Memoh connection has not been loaded yet.");
    return memohSecureBase;
  }
  const raw = memohBaseInput.value.trim().replace(/\/+$/, "");
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error("Use HTTPS for your Memoh server.");
  }
  if (url.username || url.password) throw new Error("Do not put credentials in the server URL.");
  if (url.search || url.hash) {
    throw new Error("Do not include a query or fragment in the Memoh API base URL.");
  }
  // Hosted Memoh serves its API below /api; retain that prefix for REST and
  // WebSocket requests instead of silently dropping it.
  const normalized = url.origin + url.pathname.replace(/\/+$/, "");
  const token = sessionStorage.getItem(memohTokenKey);
  const pinnedBase = sessionStorage.getItem(memohBaseKey);
  if (token && !pinnedBase) {
    throw new Error("The saved Memoh connection is incomplete. Disconnect and sign in again.");
  }
  if (token && normalized !== pinnedBase) {
    throw new Error("The server address changed while connected. Disconnect before switching servers.");
  }
  return normalized;
}
async function memohRequest(path, options = {}) {
  if (memohSecureBridge?.checked) {
    let body;
    if (options.body !== undefined) {
      try { body = typeof options.body === "string" ? JSON.parse(options.body) : options.body; }
      catch { throw new Error("Secure Memoh requests require valid JSON bodies."); }
    }
    return freedomWorkerRequest("/memoh" + path, {
      method: options.method || "GET",
      ...(body !== undefined ? { body } : {})
    });
  }
  const token = sessionStorage.getItem(memohTokenKey);
  const base = memohBaseUrl();
  const headers = new Headers(options.headers || {});
  if (token) headers.set("Authorization", "Bearer " + token);
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(base + path, { ...options, headers, cache: "no-store", credentials: "omit", redirect: "error" });
  if (!response.ok) {
    // A delayed 401 from an old request must not disconnect a newer login.
    if (token && response.status === 401 &&
        sessionStorage.getItem(memohTokenKey) === token &&
        sessionStorage.getItem(memohBaseKey) === base) {
      clearMemohConnection("Memoh session expired. Sign in again.");
      throw new Error("Memoh session expired. Sign in again.");
    }
    let detail = "Request failed (" + response.status + ").";
    try { const data = await response.json(); detail = data.message || data.error || detail; } catch {}
    throw new Error(detail);
  }
  return response.status === 204 ? null : response.json();
}
async function loadMemohConnectors(botId = memohBots.value) {
  const selection = ++memohConnectorSelection;
  const epoch = memohConnectionEpoch;
  const current = () => selection === memohConnectorSelection && epoch === memohConnectionEpoch && memohBots.value === botId;
  memohConnectors?.replaceChildren();
  if (!botId || (!sessionStorage.getItem(memohTokenKey) && !(memohSecureBridge?.checked && memohSecureConnected))) {
    if (memohConnectorStatus) memohConnectorStatus.textContent = "Choose a connected bot to inspect its services.";
    if (memohRefreshConnectors) memohRefreshConnectors.disabled = true;
    return;
  }
  if (memohRefreshConnectors) memohRefreshConnectors.disabled = true;
  if (memohConnectorStatus) memohConnectorStatus.textContent = "Loading connected services…";
  try {
    const data = await memohRequest("/bots/" + encodeURIComponent(botId) + "/connectors");
    if (!current()) return;
    const items = Array.isArray(data.items) ? data.items.filter(item => item && typeof item.connection_id === "string" && item.connection_id) : [];
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "tiny muted";
      empty.textContent = "No services are connected to this bot yet. Open Memoh Apps to add one.";
      memohConnectors?.append(empty);
    }
    for (const item of items) {
      const card = document.createElement("div");
      card.className = "tile";
      const title = document.createElement("b");
      title.textContent = item.alias || item.connector_type || "Connected service";
      const detail = document.createElement("span");
      detail.textContent = "Status: " + String(item.status || "unknown") + " · " + (item.enabled ? "enabled" : "disabled");
      card.append(title, detail);
      if (typeof item.tool_discovery_error === "string" && item.tool_discovery_error) { const warning = document.createElement("span"); warning.className = "tiny muted"; warning.textContent = "Tool discovery warning: " + item.tool_discovery_error; card.append(warning); }
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "secondary";
      toggle.textContent = item.enabled ? "Disable service" : "Enable service";
      toggle.addEventListener("click", async () => {
        toggle.disabled = true;
        try {
          await memohRequest("/bots/" + encodeURIComponent(botId) + "/connectors/" + encodeURIComponent(item.connection_id), {
            method: "PATCH", body: JSON.stringify({ enabled: !item.enabled })
          });
          if (current()) await loadMemohConnectors(botId);
        } catch (error) {
          if (current()) memohConnectorStatus.textContent = error.message || String(error);
          toggle.disabled = false;
        }
      });
      card.append(toggle);
      if (["reauth_required", "authorization_required", "authorization_failed", "waiting_for_authorization"].includes(item.status)) {
        const reauth = document.createElement("button");
        reauth.type = "button";
        reauth.className = "secondary";
        reauth.textContent = "Prepare reauthorization link";
        reauth.addEventListener("click", async () => {
          reauth.disabled = true;
          try {
            const result = await memohRequest("/bots/" + encodeURIComponent(botId) + "/connectors/" + encodeURIComponent(item.connection_id) + "/reauth", { method: "POST" });
            if (!current()) return;
            if (typeof result.authorization_url !== "string" || !result.authorization_url) throw new Error("Memoh did not return an authorization URL.");
            const url = new URL(result.authorization_url);
            if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) || url.username || url.password) throw new Error("Memoh returned an unsafe authorization URL.");
            const link = document.createElement("a");
            link.href = url.href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.className = "launch-button";
            link.textContent = "Continue authorization";
            card.append(link);
            reauth.textContent = "Authorization link ready";
          } catch (error) {
            if (current()) memohConnectorStatus.textContent = error.message || String(error);
            reauth.disabled = false;
          }
        });
        card.append(reauth);
      }
      const disconnect = document.createElement("button");
      disconnect.type = "button";
      disconnect.className = "secondary";
      disconnect.textContent = "Disconnect and delete saved credentials";
      disconnect.addEventListener("click", async () => {
        if (!confirm("Disconnect " + (item.alias || item.connector_type || "this service") + "? This deletes its saved connection and credentials from Connect-It.")) return;
        disconnect.disabled = true;
        try {
          await memohRequest("/bots/" + encodeURIComponent(botId) + "/connectors/" + encodeURIComponent(item.connection_id), { method: "DELETE" });
          if (current()) await loadMemohConnectors(botId);
        } catch (error) {
          if (current()) memohConnectorStatus.textContent = error.message || String(error);
          disconnect.disabled = false;
        }
      });
      card.append(disconnect);
      memohConnectors?.append(card);
    }
    if (memohConnectorStatus) memohConnectorStatus.textContent = "Loaded " + items.length + " connected service(s). Add new services from Memoh Apps.";
  } catch (error) {
    if (current() && memohConnectorStatus) memohConnectorStatus.textContent = error.message || String(error);
  } finally {
    if (current() && memohRefreshConnectors) memohRefreshConnectors.disabled = false;
  }
}
memohRefreshConnectors?.addEventListener("click", () => loadMemohConnectors().catch(error => memohConnectorStatus.textContent = error.message || String(error)));
async function loadMemohBots(epoch = memohConnectionEpoch) {
  let data;
  try { data = await memohRequest("/bots"); }
  catch (error) { if (epoch !== memohConnectionEpoch) return; throw error; }
  if (epoch !== memohConnectionEpoch) return;
  const items = Array.isArray(data.items) ? data.items : [];
  const validBots = items.filter(bot => bot && typeof bot.id === "string" && bot.id.trim());
  memohBots.replaceChildren();
  for (const bot of validBots) {
    const option = document.createElement("option");
    option.value = bot.id;
    option.textContent = typeof bot.name === "string" ? bot.name : "Unnamed bot";
    memohBots.append(option);
  }
  memohBots.disabled = validBots.length === 0;
  if (memohRefreshConnectors) memohRefreshConnectors.disabled = validBots.length === 0;
  if (!validBots.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No accessible bots found";
    memohBots.append(option);
  }
  memohStatus.textContent = "Connected. Found " + validBots.length + " accessible bot(s).";
  if (memohAppsLink) {
    const base = memohSecureBridge?.checked ? memohSecureBase : memohBaseUrl();
    memohAppsLink.href = new URL("/", base).href;
    memohAppsLink.removeAttribute("aria-disabled");
  }
  if (validBots.length) {
    try { await loadMemohSessions(validBots[0].id); }
    catch (error) { if (epoch === memohConnectionEpoch) memohStatus.textContent = "Connected, but sessions could not be loaded: " + (error.message || error); }
    if (epoch === memohConnectionEpoch) await loadMemohConnectors(validBots[0].id);
  }
}
function clearMemohConnection(message = "Disconnected.") {
  memohConnectionEpoch++;
  memohConnectorSelection++;
  memohConnectors?.replaceChildren();
  if (memohConnectorStatus) memohConnectorStatus.textContent = "Not connected.";
  if (memohAppsLink) { memohAppsLink.removeAttribute("href"); memohAppsLink.setAttribute("aria-disabled", "true"); }
  if (memohRefreshConnectors) memohRefreshConnectors.disabled = true;
  memohBotSelection++;
  memohSessionSelection++;
  closeMemohSocket();
  memohCurrentSession = "";
  memohSessionSelect?.replaceChildren();
  memohChat?.replaceChildren();
  memohToolApprovals?.replaceChildren();
  memohApprovalNodes.clear();
  memohBackgroundNodes.clear();
  if (memohSessionSelect) memohSessionSelect.disabled = true;
  if (memohNewSession) memohNewSession.disabled = true;
  if (memohMessage) memohMessage.disabled = true;
  if (memohSend) memohSend.disabled = true;
  sessionStorage.removeItem(memohTokenKey);
  sessionStorage.removeItem(memohBaseKey);
  memohSecureConnected = false;
  memohSecureBase = "";
  syncMemohLaunchButton();
  memohPasswordInput.value = "";
  if (memohSafeMode) memohSafeMode.checked = false;
  memohBots.replaceChildren();
  const option = document.createElement("option");
  option.value = "";
  option.textContent = "Connect to load bots";
  memohBots.append(option);
  memohBots.disabled = true;
  memohStatus.textContent = message;
}
memohConnect?.addEventListener("click", async () => {
  const epoch = ++memohConnectionEpoch;
  memohConnect.disabled = true;
  memohStatus.textContent = memohSecureBridge?.checked
    ? "Connecting through the secure Freedom bridge…"
    : "Signing in directly to Memoh (development mode)…";
  try {
    if (memohSecureBridge?.checked) {
      if (!freedomUseAccess?.checked) {
        if (freedomUseAccess) freedomUseAccess.checked = true;
        syncFreedomAuthMode();
      }
      if (memohBaseInput) memohBaseInput.disabled = true;
      let status;
      if (memohUserInput.value.trim() && memohPasswordInput.value) {
        await freedomWorkerRequest("/memoh/session", {
          method: "POST",
          body: { username: memohUserInput.value.trim(), password: memohPasswordInput.value }
        });
        status = await freedomWorkerRequest("/memoh/session");
      } else {
        status = await freedomWorkerRequest("/memoh/session");
        if (!status.connected) throw new Error("Enter your Memoh username and password to connect this account.");
      }
      if (!status.connected || typeof status.baseUrl !== "string") {
        throw new Error("The secure Memoh session could not be confirmed.");
      }
      if (epoch !== memohConnectionEpoch) return;
      memohSecureConnected = true;
      memohSecureBase = status.baseUrl;
      sessionStorage.removeItem(memohTokenKey);
      sessionStorage.removeItem(memohBaseKey);
      syncMemohLaunchButton();
      memohPasswordInput.value = "";
      await loadMemohBots(epoch);
    } else {
      const base = memohBaseUrl();
      const response = await fetch(base + "/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        body: JSON.stringify({ username: memohUserInput.value.trim(), password: memohPasswordInput.value })
      });
      const data = await response.json().catch(() => ({}));
      if (epoch !== memohConnectionEpoch) return;
      if (!response.ok || typeof data.access_token !== "string") {
        throw new Error(data.message || data.error || "Memoh sign-in failed (" + response.status + ").");
      }
      sessionStorage.setItem(memohTokenKey, data.access_token);
      sessionStorage.setItem(memohBaseKey, base);
      syncMemohLaunchButton();
      memohPasswordInput.value = "";
      await loadMemohBots(epoch);
    }
  } catch (error) {
    if (epoch !== memohConnectionEpoch) return;
    memohPasswordInput.value = "";
    if (memohSecureBridge?.checked) {
      memohStatus.textContent = error.message || String(error);
    } else {
      clearMemohConnection(error.message || String(error));
    }
  } finally {
    memohConnect.disabled = false;
  }
});
memohDisconnect?.addEventListener("click", async () => {
  if (memohSecureBridge?.checked) {
    try {
      await freedomWorkerRequest("/memoh/session", { method: "DELETE" });
    } catch (error) {
      memohStatus.textContent = "Could not disconnect the server-side Memoh session: " + (error.message || error);
      return;
    }
  }
  clearMemohConnection();
});
if (memohBaseInput) {
  const savedBase = sessionStorage.getItem(memohBaseKey);
  if (savedBase) memohBaseInput.value = savedBase;
  memohBaseInput.disabled = Boolean(memohSecureBridge?.checked);
  if (!memohSecureBridge?.checked && sessionStorage.getItem(memohTokenKey)) {
    syncMemohLaunchButton();
    loadMemohBots().catch(error => clearMemohConnection("Session unavailable: " + (error.message || error)));
  }
}


// Memoh conversation and streaming chat. Freedom sends only explicit user
// messages; it does not synthesize approvals for agent tool requests.
const memohSessionSelect = document.querySelector("#memoh-session");
const memohNewSession = document.querySelector("#memoh-new-session");
const memohChat = document.querySelector("#memoh-chat");
const memohChatForm = document.querySelector("#memoh-chat-form");
const memohMessage = document.querySelector("#memoh-message");
const memohSend = document.querySelector("#memoh-send");
const memohReconnect = document.querySelector("#memoh-reconnect");
const memohAbort = document.querySelector("#memoh-abort");
const memohSafeMode = document.querySelector("#memoh-safe-mode");
const memohToolApprovals = document.querySelector("#memoh-tool-approvals");
const memohApprovalNodes = new Map();
const memohBackgroundNodes = new Map();
const memohPendingControls = new Map();
const approvalCount = document.querySelector("#approval-count");
const approvalSummary = document.querySelector("#approval-summary");
const reviewAgentApprovals = document.querySelector("#review-agent-approvals");
function refreshApprovalCenter() {
  const count = memohApprovalNodes.size;
  if (approvalCount) approvalCount.textContent = count + (count === 1 ? " pending" : " pending");
  if (approvalSummary) {
    approvalSummary.textContent = count
      ? "There " + (count === 1 ? "is " : "are ") + count + " decision(s) waiting in Tools → Memoh."
      : (sessionStorage.getItem(memohTokenKey) || memohSecureConnected)
        ? "No pending Memoh decisions."
        : "Connect a Memoh bot to receive approval requests and agent questions.";
  }
  if (reviewAgentApprovals) reviewAgentApprovals.disabled = count === 0;
}
if (memohToolApprovals && typeof MutationObserver !== "undefined") {
  new MutationObserver(refreshApprovalCenter).observe(memohToolApprovals, { childList: true });
}
reviewAgentApprovals?.addEventListener("click", () => {
  document.querySelector('[data-view="tools"]')?.click();
});
refreshApprovalCenter();
let memohSocket = null;
let memohCurrentSession = "";
let memohCurrentRun = "";
let memohRunActive = false;
let memohRunBubble = null;

function memohBubble(role, value) {
  const node = document.createElement("div");
  node.className = "bubble " + role;
  node.textContent = value;
  memohChat.append(node);
  memohChat.scrollTop = memohChat.scrollHeight;
  return node;
}
function closeMemohSocket() {
  if (memohSocket) { memohSocket.close(); memohSocket = null; }
  memohCurrentRun = "";
  memohRunActive = false;
  memohRunBubble = null;
  memohPendingControls.clear();
  if (memohAbort) memohAbort.disabled = true;
  if (memohReconnect) memohReconnect.disabled = true;
}
function setMemohChatEnabled(enabled) {
  memohSessionSelect.disabled = !enabled;
  memohNewSession.disabled = !enabled;
  const safe = !!memohSafeMode?.checked;
  memohMessage.disabled = !enabled || !memohCurrentSession || !safe || memohRunActive;
  memohSend.disabled = !enabled || !memohCurrentSession || !safe || memohRunActive;
  memohReconnect.disabled = enabled || !memohCurrentSession;
}
async function loadMemohSessions(botId) {
  const selection = ++memohBotSelection;
  let data;
  try {
    data = await memohRequest("/bots/" + encodeURIComponent(botId) + "/sessions?types=chat&limit=30");
  } catch (error) {
    if (selection !== memohBotSelection || memohBots.value !== botId) return;
    throw error;
  }
  if (selection !== memohBotSelection || memohBots.value !== botId) return;
  const items = Array.isArray(data.items) ? data.items : [];
  memohSessionSelect.replaceChildren();
  for (const session of items) {
    if (!session || typeof session.id !== "string") continue;
    const option = document.createElement("option");
    option.value = session.id;
    option.textContent = session.title || "Conversation";
    memohSessionSelect.append(option);
  }
  memohSessionSelect.disabled = false;
  memohNewSession.disabled = false;
  if (items.length) await selectMemohSession(items[0].id, botId);
  else await createMemohSession(botId, selection);
}
async function createMemohSession(botId = memohBots.value, expectedSelection = memohBotSelection) {
  if (!botId) return;
  const session = await memohRequest("/bots/" + encodeURIComponent(botId) + "/sessions", {
    method: "POST",
    body: JSON.stringify({ title: "New conversation", channel_type: "local", type: "chat" })
  });
  if (expectedSelection !== memohBotSelection || memohBots.value !== botId) return;
  if (!session || typeof session.id !== "string") throw new Error("Memoh did not return a session ID.");
  const option = document.createElement("option");
  option.value = session.id;
  option.textContent = session.title || "New conversation";
  memohSessionSelect.append(option);
  memohSessionSelect.value = session.id;
  await selectMemohSession(session.id, botId);
}
async function selectMemohSession(sessionId, botId = memohBots.value) {
  const selection = ++memohSessionSelection;
  const botSelection = memohBotSelection;
  if (!botId || !sessionId) return;
  closeMemohSocket();
  memohCurrentSession = sessionId;
  memohReconnect.disabled = true;
  memohChat.replaceChildren();
  memohToolApprovals.replaceChildren();
  memohApprovalNodes.clear();
  memohBackgroundNodes.clear();
  setMemohChatEnabled(false);
  try {
    const data = await memohRequest("/bots/" + encodeURIComponent(botId) + "/messages?session_id=" + encodeURIComponent(sessionId) + "&limit=30");
    if (selection !== memohSessionSelection || botSelection !== memohBotSelection || memohBots.value !== botId) return;
    for (const turn of (Array.isArray(data.items) ? data.items : [])) {
      if (turn.role === "user" && typeof turn.text === "string") memohBubble("user", turn.text);
      if (turn.role === "assistant" && Array.isArray(turn.messages)) {
        const text = turn.messages.filter(m => m && m.type === "text" && typeof m.content === "string").map(m => m.content).join("\n");
        if (text) memohBubble("assistant", text);
      }
    }
  } catch (error) {
    if (selection !== memohSessionSelection || botSelection !== memohBotSelection || memohBots.value !== botId) return;
    memohBubble("assistant", "Could not load conversation history: " + (error.message || error));
  }
  if (selection !== memohSessionSelection || botSelection !== memohBotSelection || memohBots.value !== botId) return;
  let socket;
  try {
    if (memohSecureBridge?.checked) {
      const ticket = await freedomWorkerRequest("/memoh/ws-ticket", {
        method: "POST",
        body: { botId }
      });
      if (selection !== memohSessionSelection || botSelection !== memohBotSelection || memohBots.value !== botId) return;
      const workerBase = freedomWorkerBase().replace(/^https:/, "wss:").replace(/^http:/, "ws:");
      const socketUrl = workerBase + "/memoh/bots/" + encodeURIComponent(botId) + "/web/ws";
      socket = new WebSocket(socketUrl, ["freedom-chat-v1", "freedom-auth." + ticket.ticket]);
    } else {
      const base = memohBaseUrl();
      const wsBase = new URL(base);
      wsBase.protocol = wsBase.protocol === "https:" ? "wss:" : "ws:";
      const token = sessionStorage.getItem(memohTokenKey);
      const apiPath = wsBase.pathname.replace(/\/+$/, "");
      const socketUrl = wsBase.origin.replace(/^https:/, "wss:").replace(/^http:/, "ws:") + apiPath + "/bots/" + encodeURIComponent(botId) + "/web/ws?token=" + encodeURIComponent(token);
      socket = new WebSocket(socketUrl);
    }
  } catch (error) {
    if (selection !== memohSessionSelection || botSelection !== memohBotSelection || memohBots.value !== botId) return;
    memohStatus.textContent = "Could not open secure chat connection: " + (error.message || error);
    setMemohChatEnabled(false);
    memohReconnect.disabled = !memohCurrentSession;
    return;
  }
  memohSocket = socket;
  socket.onopen = () => {
    if (memohSocket !== socket) return;
    memohStatus.textContent = "Connected. Chat is ready.";
    setMemohChatEnabled(true);
    memohReconnect.disabled = true;
  };
  socket.onclose = () => {
    if (memohSocket !== socket) return;
    memohSocket = null;
    memohCurrentRun = "";
    memohRunActive = false;
    memohRunBubble = null;
    memohPendingControls.clear();
    memohAbort.disabled = true;
    memohStatus.textContent = "Chat connection closed. Re-select the conversation to reconnect.";
    memohMessage.disabled = true;
    memohSend.disabled = true;
    memohReconnect.disabled = !memohCurrentSession;
  };
  socket.onerror = () => {
    if (memohSocket === socket) memohStatus.textContent = "Chat connection error. Check Memoh server CORS and WebSocket access.";
  };
  socket.onmessage = event => {
    if (memohSocket !== socket || typeof event.data !== "string") return;
    let item;
    try { item = JSON.parse(event.data); } catch { return; }
    if (item.type === "run_accepted") {
      memohCurrentRun = item.run_id || "";
      memohRunActive = !!memohCurrentRun;
      setMemohChatEnabled(true);
      memohAbort.disabled = !memohCurrentRun;
      if (!memohRunBubble) memohRunBubble = memohBubble("assistant", "");
    } else if (item.type === "control_ack") {
      const pending = memohPendingControls.get(item.control_id);
      if (pending) {
        memohPendingControls.delete(item.control_id);
        if (pending.detail) pending.detail.textContent = item.applied ? pending.successText : "Memoh did not apply this response" + (item.code ? " (" + item.code + ")." : ". You can try again.");
        if (!item.applied) pending.buttons?.forEach(button => button.disabled = false);
      }
      if (item.control === "abort") {
        memohStatus.textContent = item.applied ? "Stop request acknowledged." : "Memoh could not apply the stop request" + (item.code ? " (" + item.code + ")." : ".");
      }
    } else if (item.type === "runtime_snapshot" && item.snapshot?.current_run_view) {
      const currentView = item.snapshot.current_run_view;
      memohCurrentRun = currentView.run_id || memohCurrentRun;
      memohRunActive = !!memohCurrentRun && !["completed","aborted","errored","lost"].includes(currentView.status);
      setMemohChatEnabled(true);
      memohAbort.disabled = !memohRunActive;
      for (const message of (currentView.messages || [])) renderMemohToolApproval(message);
      const msgs = currentView.messages || [];
      const text = msgs.filter(m => m && m.type === "text" && typeof m.content === "string").map(m => m.content).join("\n");
      if (text) { if (!memohRunBubble) memohRunBubble = memohBubble("assistant", text); else memohRunBubble.textContent = text; }
    } else if (item.type === "runtime_delta") {
      const delta = item.delta || {};
      for (const message of (delta.message_upserts || [])) renderMemohToolApproval(message);
      const parts = (delta.message_appends || []).filter(m => m && m.type === "text" && typeof m.content === "string").map(m => m.content);
      if (parts.length) {
        if (!memohRunBubble) memohRunBubble = memohBubble("assistant", "");
        memohRunBubble.textContent += parts.join("");
      }
      const view = delta.current_run_view;
      if (view?.run_id) {
        memohCurrentRun = view.run_id;
        memohRunActive = !["completed","aborted","errored","lost"].includes(view.status);
        setMemohChatEnabled(true);
        memohAbort.disabled = !memohRunActive;
      }
      if (view && Array.isArray(view.messages)) {
        for (const message of view.messages) renderMemohToolApproval(message);
        const text = view.messages.filter(m => m && m.type === "text" && typeof m.content === "string").map(m => m.content).join("\n");
        if (text) { if (!memohRunBubble) memohRunBubble = memohBubble("assistant", text); else memohRunBubble.textContent = text; }
      }
      if (view && ["completed","aborted","errored","lost"].includes(view.status)) { memohCurrentRun = ""; memohRunActive = false; memohRunBubble = null; memohAbort.disabled = true; setMemohChatEnabled(true); }
    } else if (item.type === "run_rejected" || item.type === "error") {
      memohBubble("assistant", item.message || "Memoh could not process that message.");
      memohCurrentRun = ""; memohRunActive = false; memohRunBubble = null; memohAbort.disabled = true; setMemohChatEnabled(true);
    }
    memohChat.scrollTop = memohChat.scrollHeight;
  };
}
function renderMemohToolApproval(message) {
  if (!message || message.type !== "tool") return;
  const background = message.background_task;
  if (background) {
    const key = String(message.tool_call_id || message.id);
    let card = memohBackgroundNodes.get(key);
    if (!card) {
      card = document.createElement("div");
      card.className = "tile memoh-background-task";
      memohChat.append(card);
      memohBackgroundNodes.set(key, card);
    }
    const heading = document.createElement("b");
    heading.textContent = message.name || "Background task";
    const status = document.createElement("p");
    status.className = "tiny muted";
    status.textContent = "Status: " + (background.status || background.event || "in progress") + (background.duration ? " · " + background.duration : "") + (Number.isFinite(background.exit_code) ? " · exit " + background.exit_code : "");
    const output = document.createElement("pre");
    output.className = "tiny muted";
    output.textContent = String(background.output_tail || background.tail || background.chunk || "").slice(-2400);
    card.replaceChildren(heading, status);
    if (output.textContent) card.append(output);
  }
  const approval = message.approval;
  if (approval?.approval_id) {
    const existing = memohApprovalNodes.get(approval.approval_id);
    if (approval.status !== "pending" || approval.can_approve === false) {
      existing?.remove();
      memohApprovalNodes.delete(approval.approval_id);
    } else if (!existing && approval.can_approve !== false) {
      const card = document.createElement("div");
      card.className = "tile";
      const heading = document.createElement("b");
      heading.textContent = "Approval requested: " + (message.name || "tool");
      const detail = document.createElement("p");
      detail.className = "tiny muted";
      detail.textContent = "Review the requested operation and arguments before deciding.";
      const args = document.createElement("pre");
      args.className = "tiny muted";
      try { args.textContent = JSON.stringify(message.input ?? {}, null, 2).slice(0, 1800); }
      catch { args.textContent = "Tool arguments unavailable."; }
      const reasonInput = document.createElement("textarea");
      reasonInput.rows = 2;
      reasonInput.placeholder = "Optional reason if rejecting";
      reasonInput.setAttribute("aria-label", "Optional reason for rejecting this tool request");
      card.append(heading, detail, args, reasonInput);
      const choices = (approval.options || []).filter(choice => choice.kind === "allow_once" || choice.kind === "reject_once");
      if (!approval.options?.length) choices.push({ name: "Approve once", kind: "allow_once" }, { name: "Reject once", kind: "reject_once" });
      if (approval.options?.length && !choices.some(choice => choice.kind === "reject_once")) choices.push({ name: "Reject once", kind: "reject_once" });
      if (!choices.length) {
        const note = document.createElement("p");
        note.className = "tiny muted";
        note.textContent = "No one-time decision is available. Freedom will not grant persistent access.";
        card.append(note);
      }
      for (const choice of choices) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = choice.kind === "reject_once" ? "secondary" : "";
        btn.textContent = choice.name || choice.kind || "Respond";
        btn.addEventListener("click", () => {
          if (!memohSocket || memohSocket.readyState !== WebSocket.OPEN || !memohCurrentRun) return;
          const reject = choice.kind === "reject_once";
          const controlId = crypto.randomUUID();
          const buttons = [...card.querySelectorAll("button")];
          memohSocket.send(JSON.stringify({ type: "tool_approval_response", run_id: memohCurrentRun, session_id: memohCurrentSession, decision_id: approval.approval_id, control_id: controlId, decision: reject ? "reject" : "approve", option_id: choice.id, reason: reject ? reasonInput.value.trim() : undefined }));
          buttons.forEach(other => other.disabled = true);
          const successText = reject ? "Rejection acknowledged by Memoh." : "Approval acknowledged by Memoh.";
          detail.textContent = reject ? "Rejection sent; waiting for server confirmation…" : "Approval sent; waiting for server confirmation…";
          memohPendingControls.set(controlId, { detail, buttons, successText });
        });
        card.append(btn);
      }
      memohToolApprovals.append(card);
      memohApprovalNodes.set(approval.approval_id, card);
    }
  }

  const userInput = message.user_input;
  if (!userInput?.user_input_id) return;
  const decisionId = userInput.user_input_id;
  const existing = memohApprovalNodes.get(decisionId);
  if (userInput.status !== "pending" || userInput.can_respond === false) {
    existing?.remove();
    memohApprovalNodes.delete(decisionId);
    return;
  }
  if (existing || userInput.can_respond === false) return;

  const card = document.createElement("div");
  card.className = "tile";
  const heading = document.createElement("b");
  heading.textContent = "Agent needs your input";
  card.append(heading);
  const controls = [];
  for (const question of (Array.isArray(userInput.questions) ? userInput.questions : [])) {
    if (!question || typeof question.id !== "string" || !["single_select","multi_select","text"].includes(question.kind)) continue;
    const group = document.createElement("div");
    group.className = "memoh-question";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", question.text || "Question");
    if (question.required) group.setAttribute("aria-required", "true");
    const label = document.createElement("label");
    label.textContent = question.text || "Question";
    group.append(label);
    const options = Array.isArray(question.options) ? question.options : [];
    if (question.kind === "single_select" || question.kind === "multi_select") {
      const inputs = [];
      for (const option of options) {
        if (!option || typeof option.id !== "string") continue;
        const line = document.createElement("label");
        line.className = "memoh-choice";
        const input = document.createElement("input");
        input.type = question.kind === "single_select" ? "radio" : "checkbox";
        input.name = "memoh-" + decisionId + "-" + question.id;
        input.value = option.id;
        line.append(input, document.createTextNode(option.label || option.id));
        group.append(line);
        inputs.push(input);
      }
      controls.push({ question, inputs });
    }
    if (question.kind === "text") {
      const input = document.createElement("textarea");
      input.id = "memoh-question-" + decisionId + "-" + question.id;
      label.htmlFor = input.id;
      input.rows = 2;
      input.required = question.required === true;
      input.placeholder = question.placeholder || "Your answer";
      group.append(input);
      controls.push({ question, textInput: input });
    } else if (question.allow_custom) {
      const custom = document.createElement("input");
      custom.type = "text";
      custom.placeholder = "Other (optional)";
      custom.setAttribute("aria-label", "Other answer for " + (question.text || "question"));
      group.append(custom);
      controls[controls.length - 1].customInput = custom;
    }
    card.append(group);
  }
  const detail = document.createElement("p");
  detail.className = "tiny muted";
  const submit = document.createElement("button");
  submit.type = "button";
  submit.textContent = "Submit answers";
  submit.addEventListener("click", () => {
    if (!memohSocket || memohSocket.readyState !== WebSocket.OPEN || !memohCurrentRun) {
      detail.textContent = "Chat disconnected. Reconnect before submitting.";
      return;
    }
    const answers = [];
    for (const control of controls) {
      const q = control.question;
      const answer = { question_id: q.id };
      if (control.textInput) {
        answer.text = control.textInput.value.trim();
      } else {
        answer.option_ids = control.inputs.filter(input => input.checked).map(input => input.value);
        if (control.customInput?.value.trim()) answer.custom_text = control.customInput.value.trim();
      }
      const hasAnswer = !!answer.text || !!answer.custom_text || !!answer.option_ids?.length;
      if (q.required && !hasAnswer) {
        detail.textContent = "Please answer the required question: " + (q.text || "Question");
        return;
      }
      if (hasAnswer) answers.push(answer);
    }
    const controlId = crypto.randomUUID();
    memohSocket.send(JSON.stringify({ type: "user_input_response", run_id: memohCurrentRun, session_id: memohCurrentSession, decision_id: decisionId, control_id: controlId, answers }));
    submit.disabled = true;
    cancel.disabled = true;
    detail.textContent = "Answers sent; waiting for server confirmation…";
    memohPendingControls.set(controlId, { detail, buttons: [submit, cancel], successText: "Answers acknowledged by Memoh." });
  });
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary";
  cancel.textContent = "Cancel request";
  cancel.addEventListener("click", () => {
    if (!memohSocket || memohSocket.readyState !== WebSocket.OPEN || !memohCurrentRun) return;
    const controlId = crypto.randomUUID();
    memohSocket.send(JSON.stringify({ type: "user_input_response", run_id: memohCurrentRun, session_id: memohCurrentSession, decision_id: decisionId, control_id: controlId, canceled: true, reason: "Canceled by user in Project Freedom." }));
    submit.disabled = true;
    cancel.disabled = true;
    detail.textContent = "Cancellation sent; waiting for server confirmation…";
    memohPendingControls.set(controlId, { detail, buttons: [submit, cancel], successText: "Cancellation acknowledged by Memoh." });
  });
  card.append(detail, submit, cancel);
  memohToolApprovals.append(card);
  memohApprovalNodes.set(decisionId, card);
}
memohReconnect?.addEventListener("click", () => {
  if (!memohCurrentSession || !memohBots.value) return;
  selectMemohSession(memohCurrentSession, memohBots.value).catch(error => memohStatus.textContent = error.message || String(error));
});
memohAbort?.addEventListener("click", () => {
  if (!memohCurrentRun || !memohCurrentSession || !memohSocket || memohSocket.readyState !== WebSocket.OPEN) return;
  const controlId = crypto.randomUUID();
  memohSocket.send(JSON.stringify({ type: "abort", run_id: memohCurrentRun, session_id: memohCurrentSession, control_id: controlId }));
  memohPendingControls.set(controlId, { successText: "Stop request acknowledged by Memoh." });
  memohAbort.disabled = true;
  memohStatus.textContent = "Stop requested. Waiting for Memoh to acknowledge…";
});
memohSafeMode?.addEventListener("change", () => {
  setMemohChatEnabled(!!memohSocket && memohSocket.readyState === WebSocket.OPEN);
});
memohChatForm?.addEventListener("submit", event => {
  event.preventDefault();
  const text = memohMessage.value.trim();
  if (!text) return;
  if (!memohSafeMode?.checked) {
    memohStatus.textContent = "Confirm that this bot requires approval for every external tool before sending messages.";
    return;
  }
  if (memohRunActive) {
    memohStatus.textContent = "A run is already active. Wait for it to finish or stop it before sending another message.";
    return;
  }
  if (!memohCurrentSession || !memohSocket || memohSocket.readyState !== WebSocket.OPEN) {
    memohStatus.textContent = "Chat is not connected yet. Re-select the conversation.";
    return;
  }
  try {
    memohSocket.send(JSON.stringify({ type: "message", invocation_id: crypto.randomUUID(), session_id: memohCurrentSession, text }));
    memohBubble("user", text);
    memohMessage.value = "";
    memohRunActive = true;
    setMemohChatEnabled(true);
    memohRunBubble = memohBubble("assistant", "Thinking…");
  } catch (error) {
    memohRunActive = false;
    setMemohChatEnabled(true);
    memohBubble("assistant", "Message could not be sent: " + (error.message || error));
  }
});
memohBots?.addEventListener("change", () => {
  // A safety attestation applies only to the bot the user reviewed.
  if (memohSafeMode) memohSafeMode.checked = false;
  closeMemohSocket();
  memohCurrentSession = "";
  memohSessionSelection++;
  memohChat.replaceChildren();
  memohToolApprovals.replaceChildren();
  memohApprovalNodes.clear();
  memohBackgroundNodes.clear();
  memohSessionSelect.replaceChildren();
  memohSessionSelect.disabled = true;
  memohNewSession.disabled = true;
  setMemohChatEnabled(false);
  if (memohBots.value) {
    loadMemohSessions(memohBots.value).catch(error => memohStatus.textContent = error.message || String(error));
    loadMemohConnectors(memohBots.value);
  } else {
    memohConnectorSelection++;
    memohConnectors?.replaceChildren();
    if (memohConnectorStatus) memohConnectorStatus.textContent = "Choose a bot to inspect its services.";
  }
});
memohSessionSelect?.addEventListener("change", () => selectMemohSession(memohSessionSelect.value, memohBots.value));
memohNewSession?.addEventListener("click", () => createMemohSession(memohBots.value, memohBotSelection).catch(error => memohStatus.textContent = error.message || String(error)));

/* Background task queue UI. The API token is deliberately memory-only. */
let freedomApiToken = "";
let freedomPendingCreate = null;
const freedomUseAccess = document.querySelector("#freedom-use-access");
let freedomLeaseRenewalTimer = null;
let activeLocalTaskId = null;
let localTaskCancelled = false;
const freedomApiUrl = document.querySelector("#freedom-api-url");
const freedomTokenInput = document.querySelector("#freedom-api-token");
const freedomTaskStatus = document.querySelector("#freedom-task-status");
const freedomTaskList = document.querySelector("#freedom-task-list");
const freedomActionList = document.querySelector("#freedom-action-list");
const freedomAuditList = document.querySelector("#freedom-audit-list");
const freedomDeleteTaskData = document.querySelector("#freedom-delete-task-data");
const freedomExportData = document.querySelector("#freedom-export-data");

const firebaseProjectIdInput = document.querySelector("#firebase-project-id");
const firebaseApiKeyInput = document.querySelector("#firebase-api-key");
const firebaseAppIdInput = document.querySelector("#firebase-app-id");
const firebaseAuthDomainInput = document.querySelector("#firebase-auth-domain");
const firebaseEmailInput = document.querySelector("#firebase-email");
const firebasePasswordInput = document.querySelector("#firebase-password");
const firebaseAuthStatus = document.querySelector("#firebase-auth-status");
const firebaseSignOutButton = document.querySelector("#firebase-signout");
let freedomFirebaseAuth = null;
let freedomFirebaseSdk = null;
let freedomFirebaseReady = false;
let freedomFirebaseInitPromise = null;

function firebaseConfigFromInputs() {
  const config = {
    projectId: firebaseProjectIdInput?.value.trim() || "",
    apiKey: firebaseApiKeyInput?.value.trim() || "",
    appId: firebaseAppIdInput?.value.trim() || "",
    authDomain: firebaseAuthDomainInput?.value.trim() || ""
  };
  if (!/^[a-z0-9][a-z0-9-]{4,28}[a-z0-9]$/.test(config.projectId) ||
      !/^AIza[\w-]{20,}$/.test(config.apiKey) ||
      !/^\d+:\w+:web:[\w-]+$/i.test(config.appId) ||
      !/^[a-z0-9.-]+$/.test(config.authDomain)) {
    throw new Error("Enter the Firebase project ID, public web API key, web app ID, and auth domain from Project settings.");
  }
  return config;
}
function showFirebaseAuthStatus(message) {
  if (firebaseAuthStatus) firebaseAuthStatus.textContent = message;
}
async function initializeFreedomFirebase() {
  if (freedomFirebaseInitPromise) return freedomFirebaseInitPromise;
  freedomFirebaseInitPromise = (async () => {
    let config;
    try {
      config = firebaseConfigFromInputs();
      localStorage.setItem("freedom-firebase-config", JSON.stringify(config));
    } catch (error) {
      freedomFirebaseInitPromise = null;
      throw error;
    }
    const version = "13.5.1";
    showFirebaseAuthStatus("Connecting to Firebase…");
    const sdkLoad = Promise.all([
      import("https://www.gstatic.com/firebasejs/" + version + "/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/" + version + "/firebase-auth.js")
    ]);
    let sdkTimeout;
    const [appSdk, authSdk] = await Promise.race([
      sdkLoad,
      new Promise((_, reject) => {
        sdkTimeout = setTimeout(() => reject(new Error("Firebase SDK did not load. Check your internet connection or try opening the site in Safari.")), 15000);
      })
    ]).finally(() => clearTimeout(sdkTimeout));
    const app = appSdk.getApps().length ? appSdk.getApp() : appSdk.initializeApp(config);
    const auth = authSdk.getAuth(app);
    await authSdk.setPersistence(auth, authSdk.browserLocalPersistence);
    freedomFirebaseSdk = authSdk;
    freedomFirebaseAuth = auth;
    freedomFirebaseReady = true;
    authSdk.onAuthStateChanged(auth, user => {
      const authEpoch = cloudAuthSession.advance();
      cloudAgentWorkEpoch += 1;
      setCloudAgentWorking(false);
      if (cloudAgentSend) cloudAgentSend.disabled = false;
      clearCloudAgentHistory();
      const signedIn = Boolean(user);
      if (firebaseSignOutButton) firebaseSignOutButton.disabled = !signedIn;
      if (user) {
        const verified = user.emailVerified;
        setCloudAgentStatus(verified?"Signed in. Cloud agent can authenticate your requests.":"Verify your email before using the cloud agent.");
        showFirebaseAuthStatus((verified ? "Signed in and email verified: " : "Signed in, but email verification is still required: ") + (user.email || "account"));
      } else {
        setCloudAgentStatus("Sign in to your verified Firebase account before using the cloud agent.");
        showFirebaseAuthStatus("Firebase configured. Sign in or create an account.");
      }
      if (user?.emailVerified) loadCloudAgentHistory(authEpoch).catch(error => {
        if (cloudAuthSession.isCurrent(authEpoch)) setCloudAgentStatus(error.message || String(error));
      });
    });
    return auth;
  })();
  try { return await freedomFirebaseInitPromise; }
  catch (error) { freedomFirebaseInitPromise = null; freedomFirebaseReady = false; throw error; }
}
function restoreFirebaseConfig() {
  try {
    const config = JSON.parse(localStorage.getItem("freedom-firebase-config") || "null");
    if (!config || typeof config !== "object") return;
    firebaseProjectIdInput.value = config.projectId || "";
    firebaseApiKeyInput.value = config.apiKey || "";
    firebaseAppIdInput.value = config.appId || "";
    firebaseAuthDomainInput.value = config.authDomain || "";
    initializeFreedomFirebase().catch(error => showFirebaseAuthStatus(error.message || String(error)));
  } catch (error) {
    showFirebaseAuthStatus("Saved Firebase settings could not be loaded. Re-enter them.");
  }
}
document.querySelector("#firebase-configure")?.addEventListener("click", async () => {
  const button = document.querySelector("#firebase-configure");
  button.disabled = true;
  showFirebaseAuthStatus("Checking Firebase settings and connecting…");
  try {
    await initializeFreedomFirebase();
    showFirebaseAuthStatus("Firebase settings saved. Create an account or sign in.");
  } catch (error) {
    showFirebaseAuthStatus("Firebase setup failed: " + (error.message || String(error)));
  } finally { button.disabled = false; }
});
document.querySelector("#firebase-signin")?.addEventListener("click", async () => {
  try {
    const auth = await initializeFreedomFirebase();
    const email = firebaseEmailInput.value.trim();
    const password = firebasePasswordInput.value;
    if (!email || !password) throw new Error("Enter your email and password.");
    const credential = await freedomFirebaseSdk.signInWithEmailAndPassword(auth, email, password);
    if (!credential.user.emailVerified) {
      await freedomFirebaseSdk.sendEmailVerification(credential.user);
      await freedomFirebaseSdk.signOut(auth);
      throw new Error("Verify your email using the link just sent, then sign in again.");
    }
    showFirebaseAuthStatus("Signed in as " + credential.user.email + ".");
  } catch (error) { showFirebaseAuthStatus(error.message || String(error)); }
});
document.querySelector("#firebase-signup")?.addEventListener("click", async () => {
  const button = document.querySelector("#firebase-signup");
  button.disabled = true;
  showFirebaseAuthStatus("Preparing account creation…");
  try {
    const auth = await initializeFreedomFirebase();
    const email = firebaseEmailInput.value.trim();
    const password = firebasePasswordInput.value;
    if (!email || password.length < 6) throw new Error("Enter an email and a password with at least 6 characters.");
    showFirebaseAuthStatus("Creating your account…");
    const credential = await freedomFirebaseSdk.createUserWithEmailAndPassword(auth, email, password);
    showFirebaseAuthStatus("Account created. Sending verification email…");
    await freedomFirebaseSdk.sendEmailVerification(credential.user);
    await freedomFirebaseSdk.signOut(auth);
    showFirebaseAuthStatus("Account created. Verify the email link before signing in.");
  } catch (error) { showFirebaseAuthStatus("Account creation failed: " + (error.message || String(error))); }
  finally { button.disabled = false; }
});
document.querySelector("#firebase-reset")?.addEventListener("click", async () => {
  try {
    const auth = await initializeFreedomFirebase();
    const email = firebaseEmailInput.value.trim();
    if (!email) throw new Error("Enter your email address first.");
    await freedomFirebaseSdk.sendPasswordResetEmail(auth, email);
    showFirebaseAuthStatus("If that account exists, a password-reset email has been sent.");
  } catch (error) { showFirebaseAuthStatus(error.message || String(error)); }
});
document.querySelector("#firebase-signout")?.addEventListener("click", async () => {
  try {
    if (freedomFirebaseAuth && freedomFirebaseSdk) await freedomFirebaseSdk.signOut(freedomFirebaseAuth);
    showFirebaseAuthStatus("Signed out.");
  } catch (error) { showFirebaseAuthStatus(error.message || String(error)); }
});
restoreFirebaseConfig();
function freedomWorkerBase() {
  const raw = freedomApiUrl?.value.trim();
  if (!raw) throw new Error("Enter the Worker API URL.");
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("Worker API must use HTTPS.");
  if (url.username || url.password || url.search || url.hash) throw new Error("Worker URL cannot contain credentials, query parameters, or fragments.");
  if (url.pathname !== "/") throw new Error("Worker API URL must be an origin without a path.");
  return url.href.replace(/\/$/, "");
}
async function freedomWorkerRequest(path, options = {}) {
  const base = freedomWorkerBase();
  const requestAuthEpoch = freedomFirebaseReady ? cloudAuthSession.capture() : null;
  const requestFirebaseUser = freedomFirebaseAuth?.currentUser || null;
  const useAccess = Boolean(freedomUseAccess?.checked);
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {})
  };
  if (useAccess) {
    freedomApiToken = "";
  } else if (freedomFirebaseAuth?.currentUser) {
    freedomApiToken = "";
    const firebaseUser = freedomFirebaseAuth.currentUser;
    const idToken = await firebaseUser.getIdToken();
    if (freedomFirebaseAuth?.currentUser !== firebaseUser) {
      throw new Error("The Firebase account changed while preparing this request. Retry it from the current account.");
    }
    headers.Authorization = "Bearer " + idToken;
  } else {
    if (freedomFirebaseReady) throw new Error("Sign in to your verified Firebase account first.");
    if (!freedomApiToken) freedomApiToken = freedomTokenInput?.value.trim() || "";
    if (!freedomApiToken) throw new Error("Configure Firebase sign-in or use an isolated prototype token.");
    headers.Authorization = "Bearer " + freedomApiToken;
  }
  const response = await fetch(base + path, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: useAccess ? "include" : "omit",
    cache: "no-store",
    redirect: "error"
  });
  let data;
  try { data = await response.json(); } catch { throw new Error("Worker returned an invalid response."); }
  if (requestAuthEpoch !== null && !cloudAuthSession.isCurrent(requestAuthEpoch)) {
    throw new Error("The Firebase account changed while this request was in progress. Its response was discarded.");
  }
  if (requestFirebaseUser && freedomFirebaseAuth?.currentUser !== requestFirebaseUser) {
    throw new Error("The Firebase account changed while this request was in progress. Its response was discarded.");
  }
  if (!response.ok) throw new Error(data.error || "Worker request failed (" + response.status + ").");
  return data;
}
const cloudAgentForm = document.querySelector("#cloud-agent-form");
const cloudAgentInput = document.querySelector("#cloud-agent-input");
const cloudAgentSend = document.querySelector("#cloud-agent-send");
const cloudAgentMessages = document.querySelector("#cloud-agent-messages");
const cloudAgentStatus = document.querySelector("#cloud-agent-status");
const conversationList = document.querySelector("#conversation-list");
const conversationSidebar = document.querySelector("#conversation-sidebar");
let activeConversationId = "default";
const cloudAuthSession = createSessionEpoch();
let cloudConversationSelectionVersion = 0;
let cloudAgentIsWorking = false;
let cloudAgentWorkEpoch = 0;

function setCloudAgentWorking(isWorking) {
  cloudAgentIsWorking = isWorking;
  const newConversationButton = document.querySelector("#new-conversation");
  if (newConversationButton) newConversationButton.disabled = isWorking;
  conversationList?.querySelectorAll("button").forEach(button => { button.disabled = isWorking; });
}

function setCloudAgentStatus(message) {
  if (cloudAgentStatus) cloudAgentStatus.textContent = message;
}
function addCloudAgentBubble(role, content) {
  const bubble = document.createElement("div");
  bubble.className = "bubble " + (role === "user" ? "user" : "assistant");
  bubble.textContent = content;
  cloudAgentMessages?.append(bubble);
  if (role === "user") document.querySelector("#chat")?.classList.add("has-messages");
  if (cloudAgentMessages) cloudAgentMessages.scrollTop = cloudAgentMessages.scrollHeight;
  return bubble;
}
function clearCloudAgentHistory() {
  cloudConversationSelectionVersion += 1;
  for (const id of ["improvement-proposals", "code-patch-candidates", "freedom-task-list", "freedom-action-list", "freedom-audit-list"]) {
    document.getElementById(id)?.replaceChildren();
  }
  const taskStatus = document.getElementById("freedom-task-status");
  const planStatus = document.getElementById("freedom-plan-status");
  if (taskStatus) taskStatus.textContent = "Sign in to load your private tasks.";
  if (planStatus) planStatus.textContent = "Sign in to load your private proposals.";
  if (conversationList) conversationList.replaceChildren();
  activeConversationId = "default";
  conversationSidebar?.classList.remove("open");
  if (!cloudAgentMessages) return;
  cloudAgentMessages.replaceChildren();
  document.querySelector("#chat")?.classList.remove("has-messages");
  addCloudAgentBubble("assistant", "Sign in with your verified account to load your private cloud-agent history.");
}
function renderCloudAgentHistory(messages) {
  if (!cloudAgentMessages) return;
  cloudAgentMessages.replaceChildren();
  document.querySelector("#chat")?.classList.toggle("has-messages", messages.some(item => item.role === "user"));
  if (!messages.length) {
    addCloudAgentBubble("assistant", "I'm ready. Ask me a question, request web research, or ask me to save a note.");
    return;
  }
  for (const item of messages) addCloudAgentBubble(item.role, item.content);
}
function addCloudAgentSources(sources) {
  if (!cloudAgentMessages || !Array.isArray(sources) || !sources.length) return;
  const container = document.createElement("div");
  container.className = "bubble assistant tiny";
  const heading = document.createElement("b");
  heading.textContent = "Sources";
  container.append(heading);
  for (const source of sources.slice(0, 8)) {
    const link = document.createElement("a");
    link.href = source.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = source.title || source.url;
    const item = document.createElement("div");
    item.append(link);
    container.append(item);
  }
  cloudAgentMessages.append(container);
}
function renderCloudConversations(items) {
  if (!conversationList) return;
  conversationList.replaceChildren();
  for (const conversation of items) {
    const title = conversation.title || "New chat";
    const row = document.createElement("div");
    row.className = "conversation-row";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "conversation-item" + (conversation.id === activeConversationId ? " active" : "");
    button.textContent = title;
    button.disabled = cloudAgentIsWorking;
    button.setAttribute("aria-current", conversation.id === activeConversationId ? "page" : "false");
    button.addEventListener("click", () => {
      selectCloudConversation(conversation.id).catch(error =>
        setCloudAgentStatus("Could not load that conversation: " + (error.message || String(error))));
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "conversation-delete";
    remove.textContent = "×";
    remove.disabled = cloudAgentIsWorking;
    remove.setAttribute("aria-label", "Delete conversation: " + title);
    remove.addEventListener("click", () => {
      deleteCloudConversation(conversation.id).catch(error =>
        setCloudAgentStatus("Could not delete that conversation: " + (error.message || String(error))));
    });
    row.append(button, remove);
    conversationList.append(row);
  }
}
async function deleteCloudConversation(conversationId) {
  if (cloudAgentIsWorking) return;
  const authEpoch = cloudAuthSession.capture();
  const items = await refreshCloudConversations(authEpoch);
  if (!cloudAuthSession.isCurrent(authEpoch)) return;
  const conversation = items.find(item => item.id === conversationId);
  if (!conversation || !window.confirm("Delete “" + (conversation.title || "New chat") + "”? This cannot be undone.")) return;
  if (!cloudAuthSession.isCurrent(authEpoch)) return;
  const deletion = await cloudAuthSession.run(authEpoch, () =>
    freedomWorkerRequest("/agent/conversations/" + encodeURIComponent(conversationId), { method: "DELETE" }));
  if (!deletion.current) return;
  const remaining = await refreshCloudConversations(authEpoch);
  if (!cloudAuthSession.isCurrent(authEpoch)) return;
  if (activeConversationId === conversationId) {
    if (remaining.length) await selectCloudConversation(remaining[0].id, authEpoch);
    else await createCloudConversation(authEpoch);
  }
}
async function refreshCloudConversations(authEpoch = cloudAuthSession.capture()) {
  const response = await cloudAuthSession.run(authEpoch, () => freedomWorkerRequest("/agent/conversations"));
  if (!response.current) return [];
  const items = Array.isArray(response.value.conversations) ? response.value.conversations : [];
  if (cloudAuthSession.isCurrent(authEpoch)) renderCloudConversations(items);
  return items;
}
async function selectCloudConversation(conversationId, authEpoch = cloudAuthSession.capture()) {
  if (cloudAgentIsWorking || !cloudAuthSession.isCurrent(authEpoch)) return;
  if (typeof conversationId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) return;
  const selectionVersion = ++cloudConversationSelectionVersion;
  activeConversationId = conversationId;
  const response = await cloudAuthSession.run(authEpoch, () =>
    freedomWorkerRequest("/agent/history?conversationId=" + encodeURIComponent(conversationId)));
  if (!response.current) return;
  const data = response.value;
  if (selectionVersion !== cloudConversationSelectionVersion || activeConversationId !== conversationId ||
      !cloudAuthSession.isCurrent(authEpoch)) return;
  renderCloudAgentHistory(Array.isArray(data.messages) ? data.messages : []);
  await refreshCloudConversations(authEpoch);
  if (selectionVersion !== cloudConversationSelectionVersion || activeConversationId !== conversationId ||
      !cloudAuthSession.isCurrent(authEpoch)) return;
  conversationSidebar?.classList.remove("open");
}
async function createCloudConversation(authEpoch = cloudAuthSession.capture()) {
  if (cloudAgentIsWorking || !cloudAuthSession.isCurrent(authEpoch)) return;
  const selectionVersion = ++cloudConversationSelectionVersion;
  const conversationId = crypto.randomUUID().replace(/-/g, "");
  const creation = await cloudAuthSession.run(authEpoch, () => freedomWorkerRequest("/agent/history", {
    method: "POST",
    body: { conversationId, messages: [] }
  }));
  if (!creation.current || selectionVersion !== cloudConversationSelectionVersion) return;
  activeConversationId = conversationId;
  renderCloudAgentHistory([]);
  await refreshCloudConversations(authEpoch);
  if (selectionVersion !== cloudConversationSelectionVersion || activeConversationId !== conversationId ||
      !cloudAuthSession.isCurrent(authEpoch)) return;
  conversationSidebar?.classList.remove("open");
  cloudAgentInput?.focus();
}
async function loadCloudAgentHistory(authEpoch = cloudAuthSession.capture()) {
  if (!cloudAuthSession.isCurrent(authEpoch)) return;
  const items = await refreshCloudConversations(authEpoch);
  if (!cloudAuthSession.isCurrent(authEpoch)) return;
  if (items.length) await selectCloudConversation(items[0].id, authEpoch);
  else await createCloudConversation(authEpoch);
  if (cloudAuthSession.isCurrent(authEpoch)) {
    setCloudAgentStatus("Connected · Cloudflare Workers AI · free daily allowance.");
  }
}
document.querySelector("#new-conversation")?.addEventListener("click", () => {
  if (cloudAgentIsWorking) return;
  createCloudConversation().catch(error => setCloudAgentStatus(error.message || String(error)));
});


const improvementProposalButton = document.querySelector("#load-improvement-proposals");
const improvementProposalList = document.querySelector("#improvement-proposals");
function renderImprovementProposals(items) {
  if (!improvementProposalList) return;
  improvementProposalList.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No improvement proposals yet.";
    improvementProposalList.append(empty);
    return;
  }
  for (const proposal of items.slice(0, 50)) {
    const card = document.createElement("section");
    card.className = "bubble assistant";
    const heading = document.createElement("b");
    heading.textContent = proposal.title || "Untitled improvement";
    const status = document.createElement("p");
    status.className = "tiny muted";
    status.textContent = "Status: " + (proposal.status || "proposed") + " · Risk: " + (proposal.riskLevel || "unspecified") +
      (proposal.approvalRequired ? " · Approval required" : " · Review proposal");
    const objective = document.createElement("p");
    objective.textContent = proposal.objective || "";
    card.append(heading, status, objective);
    for (const [label, values] of [["Capability gaps", proposal.capabilityGaps], ["Implementation steps", proposal.implementationSteps], ["Verification", proposal.verification]]) {
      if (!Array.isArray(values) || !values.length) continue;
      const subheading = document.createElement("b");
      subheading.textContent = label;
      const list = document.createElement("ul");
      for (const value of values) {
        const item = document.createElement("li");
        item.textContent = String(value);
        list.append(item);
      }
      card.append(subheading, list);
    }
    improvementProposalList.append(card);
  }
}
improvementProposalButton?.addEventListener("click", async () => {
  const authEpoch = cloudAuthSession.capture();
  improvementProposalButton.disabled = true;
  improvementProposalButton.textContent = "Loading…";
  try {
    const response = await cloudAuthSession.run(authEpoch, () => freedomWorkerRequest("/improvements"));
    if (response.current && cloudAuthSession.isCurrent(authEpoch)) renderImprovementProposals(Array.isArray(response.value.improvements) ? response.value.improvements : []);
  } catch (error) {
    if (cloudAuthSession.isCurrent(authEpoch) && improvementProposalList) {
      improvementProposalList.replaceChildren();
      const message = document.createElement("p");
      message.className = "muted";
      message.textContent = "Could not load proposals: " + (error.message || String(error));
      improvementProposalList.append(message);
    }
  } finally {
    improvementProposalButton.disabled = false;
    improvementProposalButton.textContent = "Refresh proposals";
  }
});
const codePatchLoadButton = document.querySelector("#load-code-patch-candidates");
const codePatchCandidateList = document.querySelector("#code-patch-candidates");
function renderCodePatchCandidates(items) {
  if (!codePatchCandidateList) return;
  codePatchCandidateList.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No code candidates yet. Ask Freedom to inspect the project and implement a specific improvement.";
    codePatchCandidateList.append(empty);
    return;
  }
  for (const candidate of items.slice(0, 20)) {
    const card = document.createElement("section");
    card.className = "bubble assistant";
    const heading = document.createElement("b");
    heading.textContent = candidate.title || "Untitled code candidate";
    const status = document.createElement("p");
    status.className = "tiny muted";
    status.textContent = "Status: " + (candidate.status || "awaiting_validation") +
      " · Files: " + (Array.isArray(candidate.paths) ? candidate.paths.join(", ") : "not listed") +
      " · " + (candidate.createdAt || "");
    const summary = document.createElement("p");
    summary.textContent = candidate.summary || "";
    const statusMessage = document.createElement("p");
    statusMessage.className = "tiny muted";
    statusMessage.textContent = candidate.statusMessage || "";
    const pullRequest = document.createElement("a");
    if (typeof candidate.pullRequestUrl === "string" &&
        /^https:\/\/github\.com\/NappyHammer\/project-freedom\/pull\/\d+$/.test(candidate.pullRequestUrl)) {
      pullRequest.href = candidate.pullRequestUrl;
      pullRequest.target = "_blank";
      pullRequest.rel = "noopener noreferrer";
      pullRequest.textContent = "Open validation pull request";
    }
    const workflowRun = document.createElement("a");
    if (typeof candidate.workflowRunUrl === "string" &&
        /^https:\/\/github\.com\/NappyHammer\/project-freedom\/actions\/runs\/\d+$/.test(candidate.workflowRunUrl)) {
      workflowRun.href = candidate.workflowRunUrl;
      workflowRun.target = "_blank";
      workflowRun.rel = "noopener noreferrer";
      workflowRun.textContent = "View validation run";
    }
    const diff = document.createElement("pre");
    diff.textContent = typeof candidate.patch === "string" ? candidate.patch : "Patch text unavailable.";
    diff.style.whiteSpace = "pre-wrap";
    diff.style.overflowX = "auto";
    diff.style.maxHeight = "24rem";
    diff.style.fontSize = "0.75rem";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "secondary";
    copy.textContent = "Copy patch";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(typeof candidate.patch === "string" ? candidate.patch : "");
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Copy unavailable";
      }
    });
    const instructions = document.createElement("p");
    instructions.className = "tiny muted";
    instructions.textContent = "This candidate is not run in the live app. It is automatically checked by a separate isolated runner; only passing patches become reviewable pull requests. No patch is merged or deployed automatically.";
    card.append(heading, status, summary, statusMessage,
      ...(pullRequest.href ? [pullRequest] : []), ...(workflowRun.href ? [workflowRun] : []), copy, diff, instructions);
    codePatchCandidateList.append(card);
  }
}
let codePatchRefreshInFlight = false;
async function refreshCodePatchCandidates(authEpoch = cloudAuthSession.capture()) {
  if (!codePatchLoadButton || codePatchRefreshInFlight || !cloudAuthSession.isCurrent(authEpoch)) return;
  codePatchRefreshInFlight = true;
  codePatchLoadButton.disabled = true;
  codePatchLoadButton.textContent = "Loading…";
  try {
    const response = await cloudAuthSession.run(authEpoch, () => freedomWorkerRequest("/code-patches"));
    if (response.current && cloudAuthSession.isCurrent(authEpoch)) renderCodePatchCandidates(Array.isArray(response.value.codePatches) ? response.value.codePatches : []);
  } catch (error) {
    if (cloudAuthSession.isCurrent(authEpoch) && codePatchCandidateList) {
      codePatchCandidateList.replaceChildren();
      const message = document.createElement("p");
      message.className = "muted";
      message.textContent = "Could not load code candidates: " + (error.message || String(error));
      codePatchCandidateList.append(message);
    }
  } finally {
    codePatchRefreshInFlight = false;
    codePatchLoadButton.disabled = false;
    codePatchLoadButton.textContent = "Refresh code candidates";
  }
}
const startCodeCandidateButton = document.querySelector("#start-code-candidate");
startCodeCandidateButton?.addEventListener("click", () => {
  if (!cloudAgentForm || !cloudAgentInput || !cloudAgentSend) {
    setCloudAgentStatus("The cloud coding assistant is unavailable in this build.");
    return;
  }
  if (cloudAgentSend.disabled) {
    setCloudAgentStatus("Freedom is still processing another request. Please wait before starting a code candidate.");
    return;
  }
  cloudAgentInput.value = [
    "Improve Project Freedom by completing one small, safe self-improvement task.",
    "Use inspect_project_file to inspect one relevant allowlisted source file and, when available, one relevant test file before changing anything.",
    "Choose a concrete improvement that can be implemented only in allowlisted application, documentation, or test files.",
    "Then create a bounded unified Git diff and submit it with submit_code_patch for isolated validation. The inspection and submission tools are limited, so keep the task small enough to complete in at most three tool calls.",
    "Do not modify authentication, credentials, safety enforcement, Worker routing, CI, deployment, or other protected files.",
    "Explain the exact files changed, why the change helps, and what validation remains."
  ].join("\n");
  setCloudAgentStatus("Starting a self-improvement request with the signed-in cloud assistant…");
  cloudAgentForm.requestSubmit();
});
codePatchLoadButton?.addEventListener("click", refreshCodePatchCandidates);
const codePatchPanel = document.getElementById("code-patch-candidates-panel");
codePatchPanel?.addEventListener("toggle", () => {
  if (codePatchPanel.open) refreshCodePatchCandidates();
});
window.setInterval(() => {
  if (codePatchPanel?.open && document.visibilityState === "visible") {
    refreshCodePatchCandidates();
  }
}, 60_000);
cloudAgentForm?.addEventListener("submit", async event => {
  event.preventDefault();
  if (cloudAgentIsWorking) return;
  const authEpoch = cloudAuthSession.capture();
  const workEpoch = ++cloudAgentWorkEpoch;
  const message = cloudAgentInput?.value.trim() || "";
  if (!message || !cloudAuthSession.isCurrent(authEpoch)) return;
  setCloudAgentWorking(true);
  if (cloudAgentSend) cloudAgentSend.disabled = true;
  if (cloudAgentInput) cloudAgentInput.value = "";
  addCloudAgentBubble("user", message);
  const pending = addCloudAgentBubble("assistant", "Thinking…");
  setCloudAgentStatus("Working on your request.");
  try {
    const response = await cloudAuthSession.run(authEpoch, () => freedomWorkerRequest("/agent/chat", {
      method: "POST",
      body: { message, conversationId: activeConversationId }
    }));
    if (!response.current || !cloudAuthSession.isCurrent(authEpoch)) return;
    const data = response.value;
    pending.textContent = data.reply || "The cloud agent returned an empty response.";
    if (data.workflow?.type === "code_candidate") {
      const steps = Array.isArray(data.workflow.steps) ? data.workflow.steps : [];
      const trace = steps.map((step, index) =>
        (index + 1) + ". " + String(step.step || "tool") + " — " + String(step.status || "unknown") +
        (step.message ? ": " + String(step.message).slice(0, 240) : "")
      ).join("\n");
      addCloudAgentBubble("assistant",
        "Code-candidate execution trace:\n" + (trace || "No repository tool calls were recorded.") +
        "\nCandidate submitted: " + (data.workflow.submitted ? "yes" : "no") +
        "\nQueued for isolated validation: " + (data.workflow.queuedForValidation ? "yes" : "no"));
    }
    addCloudAgentSources(data.sources);
    await refreshCloudConversations(authEpoch);
    if (!cloudAuthSession.isCurrent(authEpoch)) return;
    await refreshCodePatchCandidates(authEpoch);
    if (!cloudAuthSession.isCurrent(authEpoch)) return;
    setCloudAgentStatus("Answered by " + (data.model || "Cloudflare Workers AI") +
      (data.workflow?.type === "code_candidate"
        ? (data.workflow.submitted ? " · code candidate submitted" : " · candidate workflow did not complete")
        : "") + ". Daily free usage limits apply.");
  } catch (error) {
    if (cloudAuthSession.isCurrent(authEpoch)) {
      pending.textContent = "I couldn't complete that request: " + (error.message || String(error));
      setCloudAgentStatus("Check sign-in and the Worker connection, then try again.");
    }
  } finally {
    if (workEpoch === cloudAgentWorkEpoch) {
      setCloudAgentWorking(false);
      if (cloudAgentSend) cloudAgentSend.disabled = false;
      if (cloudAgentMessages) cloudAgentMessages.scrollTop = cloudAgentMessages.scrollHeight;
    }
  }
});
const imageGenerationForm = document.querySelector("#image-gen-form");
const imageGenerationPrompt = document.querySelector("#image-gen-prompt");
const imageGenerationButton = document.querySelector("#image-gen-button");
const imageGenerationStatus = document.querySelector("#image-gen-status");
const generatedImage = document.querySelector("#generated-image");
const downloadGeneratedImage = document.querySelector("#download-generated-image");
const comfyEndpointInput = document.querySelector("#comfy-image-endpoint");
const comfyCheckpointInput = document.querySelector("#comfy-image-checkpoint");
const comfySaveButton = document.querySelector("#comfy-image-save");
const comfyEnabledInput = document.querySelector("#comfy-image-enabled");
const COMFY_SETTINGS_KEY = "freedom-comfy-image-settings";

function readComfySettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(COMFY_SETTINGS_KEY) || "{}");
    return {
      enabled: saved.enabled === true,
      endpoint: typeof saved.endpoint === "string" ? saved.endpoint : "",
      checkpoint: typeof saved.checkpoint === "string" ? saved.checkpoint : ""
    };
  } catch { return { enabled: false, endpoint: "", checkpoint: "" }; }
}

function saveComfySettings() {
  const settings = {
    enabled: comfyEnabledInput?.checked === true,
    endpoint: (comfyEndpointInput?.value || "").trim().replace(/\/+$/, ""),
    checkpoint: (comfyCheckpointInput?.value || "").trim()
  };
  if (settings.endpoint) {
    let parsed;
    try { parsed = new URL(settings.endpoint); } catch { throw new Error("Enter a valid ComfyUI server URL."); }
    const localHost = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
    if (!["https:", ...(localHost ? ["http:"] : [])].includes(parsed.protocol)) {
      throw new Error("Use HTTPS for a remote ComfyUI server. HTTP is allowed only for localhost.");
    }
    if (parsed.username || parsed.password) throw new Error("Do not put credentials in the server URL.");
  }
  if (settings.enabled && (!settings.endpoint || !settings.checkpoint)) {
    throw new Error("Enter your ComfyUI server URL and exact checkpoint filename.");
  }
  localStorage.setItem(COMFY_SETTINGS_KEY, JSON.stringify(settings));
  return settings;
}

function comfyWorkflow(prompt, checkpoint) {
  const seed = Math.floor(Math.random() * 2147483647);
  return {
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["4", 1] } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: "low quality, blurry, malformed anatomy, extra fingers, watermark, text", clip: ["4", 1] } },
    "7": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
    "3": { class_type: "KSampler", inputs: { seed, steps: 28, cfg: 6.5, sampler_name: "dpmpp_2m", scheduler: "karras", denoise: 1, model: ["4", 0], positive: ["5", 0], negative: ["6", 0], latent_image: ["7", 0] } },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    "9": { class_type: "SaveImage", inputs: { filename_prefix: "project-freedom", images: ["8", 0] } }
  };
}

async function generateWithComfy(prompt, settings) {
  const base = settings.endpoint;
  const headers = { "content-type": "application/json" };
  const queued = await fetch(base + "/prompt", {
    method: "POST", headers, body: JSON.stringify({ prompt: comfyWorkflow(prompt, settings.checkpoint) })
  });
  const queuedData = await queued.json().catch(() => ({}));
  if (!queued.ok || !queuedData.prompt_id) {
    throw new Error(queuedData.error?.message || queuedData.error || "ComfyUI could not queue the image. Check the server, checkpoint name, and CORS settings.");
  }
  const promptId = queuedData.prompt_id;
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const historyResponse = await fetch(base + "/history/" + encodeURIComponent(promptId));
    if (!historyResponse.ok) throw new Error("Could not read the ComfyUI generation status.");
    const history = await historyResponse.json();
    const record = history[promptId];
    if (!record) continue;
    if (record.status?.status_str === "error" || record.status?.completed === false && record.status?.messages?.some(item => item[0] === "execution_error")) {
      throw new Error("ComfyUI reported a workflow error. Check that the selected checkpoint and standard nodes are available.");
    }
    const images = Object.values(record.outputs || {}).flatMap(output => output.images || []);
    if (images.length) {
      const item = images[0];
      const query = new URLSearchParams({ filename: item.filename, subfolder: item.subfolder || "", type: item.type || "output" });
      const imageResponse = await fetch(base + "/view?" + query.toString());
      if (!imageResponse.ok) throw new Error("ComfyUI finished but its image could not be downloaded.");
      const blob = await imageResponse.blob();
      if (!blob.type.startsWith("image/")) throw new Error("ComfyUI returned a non-image file.");
      return { dataUri: await new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("Could not read the generated image.")); reader.readAsDataURL(blob);
      }), model: "ComfyUI · " + settings.checkpoint };
    }
  }
  throw new Error("ComfyUI did not finish within ten minutes. Check its local queue.");
}

const initialComfySettings = readComfySettings();
if (comfyEnabledInput) comfyEnabledInput.checked = initialComfySettings.enabled;
if (comfyEndpointInput) comfyEndpointInput.value = initialComfySettings.endpoint;
if (comfyCheckpointInput) comfyCheckpointInput.value = initialComfySettings.checkpoint;
comfySaveButton?.addEventListener("click", () => {
  try {
    saveComfySettings();
    if (imageGenerationStatus) imageGenerationStatus.textContent = "ComfyUI settings saved on this device. Your server must be running and reachable.";
  } catch (error) {
    if (imageGenerationStatus) imageGenerationStatus.textContent = error.message;
  }
});

imageGenerationForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const prompt = imageGenerationPrompt?.value.trim() || "";
  if (prompt.length < 3) {
    if (imageGenerationStatus) imageGenerationStatus.textContent = "Describe the image in at least three characters.";
    return;
  }
  if (imageGenerationButton) imageGenerationButton.disabled = true;
  if (imageGenerationStatus) imageGenerationStatus.textContent = "Generating your image… This can take a little while.";
  try {
    const settings = readComfySettings();
    const result = settings.enabled
      ? await generateWithComfy(prompt, settings)
      : await freedomWorkerRequest("/agent/image", { method: "POST", body: { prompt } });
    if (!result || typeof result.dataUri !== "string" || !result.dataUri.startsWith("data:image/jpeg;base64,")) {
      throw new Error("The image service returned an invalid image.");
    }
    if (generatedImage) {
      generatedImage.src = result.dataUri;
      generatedImage.hidden = false;
    }
    if (downloadGeneratedImage) {
      downloadGeneratedImage.href = result.dataUri;
      downloadGeneratedImage.hidden = false;
    }
    if (imageGenerationStatus) imageGenerationStatus.textContent = "Image created with " + (result.model || "FLUX") + ".";
  } catch (error) {
    if (imageGenerationStatus) imageGenerationStatus.textContent = "Image generation failed: " + (error.message || String(error));
  } finally {
    if (imageGenerationButton) imageGenerationButton.disabled = false;
  }
});

const videoGenerationForm = document.querySelector("#video-gen-form");
const videoGenerationPrompt = document.querySelector("#video-gen-prompt");
const videoGenerationScenes = document.querySelector("#video-gen-scenes");
const videoGenerationMature = document.querySelector("#video-gen-mature");
const videoGenerationButton = document.querySelector("#video-gen-button");
const videoGenerationStatus = document.querySelector("#video-gen-status");
const generatedVideo = document.querySelector("#generated-video");
const downloadGeneratedVideo = document.querySelector("#download-generated-video");
let generatedVideoUrl = "";

function loadVideoScene(dataUri) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("A generated scene image could not be opened."));
    image.src = dataUri;
  });
}

function renderSceneVideo(sceneImages, title, mimeType) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context || typeof canvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
      reject(new Error("This browser cannot render video locally. Try the latest Safari or Chrome."));
      return;
    }
    const stream = canvas.captureStream(24);
    let recorder;
    const chunks = [];
    try {
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 });
    } catch {
      stream.getTracks().forEach(track => track.stop());
      reject(new Error("This browser does not support a compatible video format."));
      return;
    }
    recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
    recorder.onerror = () => {
      stream.getTracks().forEach(track => track.stop());
      reject(new Error("The browser's video encoder stopped unexpectedly."));
    };
    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
      if (!blob.size) reject(new Error("The video encoder produced an empty file."));
      else resolve(blob);
    };
    recorder.start(1000);
    const durationPerScene = 4_000;
    const startTime = performance.now();
    const totalDuration = durationPerScene * sceneImages.length;
    const draw = now => {
      const elapsed = Math.min(now - startTime, totalDuration);
      const sceneIndex = Math.min(sceneImages.length - 1, Math.floor(elapsed / durationPerScene));
      const sceneProgress = (elapsed - sceneIndex * durationPerScene) / durationPerScene;
      const image = sceneImages[sceneIndex];
      const scale = Math.max(canvas.width / image.width, canvas.height / image.height) * (1 + sceneProgress * 0.075);
      const width = image.width * scale;
      const height = image.height * scale;
      const drift = (sceneIndex % 2 === 0 ? 1 : -1) * sceneProgress * 34;
      const x = (canvas.width - width) / 2 + drift;
      const y = (canvas.height - height) / 2;
      context.fillStyle = "#080a10";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, x, y, width, height);
      const gradient = context.createLinearGradient(0, canvas.height * 0.66, 0, canvas.height);
      gradient.addColorStop(0, "rgba(0,0,0,0)");
      gradient.addColorStop(1, "rgba(0,0,0,0.72)");
      context.fillStyle = gradient;
      context.fillRect(0, canvas.height * 0.66, canvas.width, canvas.height * 0.34);
      context.fillStyle = "#ffffff";
      context.font = "600 25px system-ui, sans-serif";
      context.textAlign = "left";
      context.fillText(title.slice(0, 78), 54, canvas.height - 48, canvas.width - 108);
      context.font = "18px system-ui, sans-serif";
      context.textAlign = "right";
      context.fillText((sceneIndex + 1) + " / " + sceneImages.length, canvas.width - 54, 52);
      if (elapsed < totalDuration) requestAnimationFrame(draw);
      else recorder.stop();
    };
    requestAnimationFrame(draw);
  });
}

videoGenerationForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const prompt = videoGenerationPrompt?.value.trim() || "";
  const sceneCount = Math.max(2, Math.min(4, Number(videoGenerationScenes?.value) || 3));
  const matureMode = videoGenerationMature?.value === "mature";
  if (matureMode && !window.confirm("Confirm you are 18 or older. Mature mode is limited to non-explicit fictional content involving adults.")) return;
  if (prompt.length < 8) {
    if (videoGenerationStatus) videoGenerationStatus.textContent = "Describe the video in at least eight characters.";
    return;
  }
  const mimeType = ["video/mp4;codecs=avc1.42E01E", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
    .find(type => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type));
  if (!mimeType) {
    if (videoGenerationStatus) videoGenerationStatus.textContent = "This browser cannot export video. Try the latest Safari or Chrome.";
    return;
  }
  if (videoGenerationButton) videoGenerationButton.disabled = true;
  if (generatedVideo) generatedVideo.hidden = true;
  if (downloadGeneratedVideo) downloadGeneratedVideo.hidden = true;
  const sceneImages = [];
  const sceneDirections = [
    "wide establishing shot that introduces the setting and subject",
    "dynamic action shot showing the main event unfolding",
    "cinematic close-up emphasizing emotion, detail, and atmosphere",
    "dramatic final wide shot that gives the story a satisfying ending"
  ];
  try {
    for (let index = 0; index < sceneCount; index++) {
      if (videoGenerationStatus) videoGenerationStatus.textContent = "Creating scene " + (index + 1) + " of " + sceneCount + "… Keep Project Freedom open.";
      const contentDirection = matureMode ? " Mature non-explicit adult themes only: all characters are clearly adults, consensual romantic or sensual atmosphere, fully clothed or non-graphic presentation; no nudity or explicit sexual activity." : "";
      const scenePrompt = prompt + contentDirection + ". Create scene " + (index + 1) + " of " + sceneCount + ": " +
        sceneDirections[index] + ". Cinematic storyboard frame, coherent subject and visual style, no text, widescreen 16:9 composition.";
      const result = await freedomWorkerRequest("/agent/image", {
        method: "POST",
        body: { prompt: scenePrompt.slice(0, 1500) }
      });
      if (!result || typeof result.dataUri !== "string" || !result.dataUri.startsWith("data:image/jpeg;base64,")) {
        throw new Error("The image service returned an invalid scene.");
      }
      sceneImages.push(await loadVideoScene(result.dataUri));
    }
    if (videoGenerationStatus) videoGenerationStatus.textContent = "All scenes are ready. Rendering your video on this device…";
    const blob = await renderSceneVideo(sceneImages, prompt, mimeType);
    if (generatedVideoUrl) URL.revokeObjectURL(generatedVideoUrl);
    generatedVideoUrl = URL.createObjectURL(blob);
    if (generatedVideo) {
      generatedVideo.src = generatedVideoUrl;
      generatedVideo.hidden = false;
    }
    if (downloadGeneratedVideo) {
      const extension = blob.type.includes("mp4") ? "mp4" : "webm";
      downloadGeneratedVideo.href = generatedVideoUrl;
      downloadGeneratedVideo.download = "project-freedom-video." + extension;
      downloadGeneratedVideo.textContent = "Save video (" + extension.toUpperCase() + ")";
      downloadGeneratedVideo.hidden = false;
    }
    if (videoGenerationStatus) videoGenerationStatus.textContent = "Your " + sceneCount + "-scene video is ready. It uses animated AI-generated images with camera movement; native AI-generated motion and audio are not included yet.";
  } catch (error) {
    if (videoGenerationStatus) videoGenerationStatus.textContent = "Video creation stopped: " + (error.message || String(error)) + (sceneImages.length ? " " + sceneImages.length + " scene(s) were created before the error." : "");
  } finally {
    if (videoGenerationButton) videoGenerationButton.disabled = false;
  }
});


const videoCompileForm = document.querySelector("#video-compile-form");
const videoCompileFiles = document.querySelector("#video-compile-files");
const videoCompileUrls = document.querySelector("#video-compile-urls");
const videoCompileTitle = document.querySelector("#video-compile-title");
const videoCompileButton = document.querySelector("#video-compile-button");
const videoCompileStatus = document.querySelector("#video-compile-status");
const compiledVideo = document.querySelector("#compiled-video");
const downloadCompiledVideo = document.querySelector("#download-compiled-video");
let compiledVideoUrl = "";

function parseVideoSourceLine(value) {
  const parts = value.split(/\\s*\\|\\s*/);
  if (parts.length > 3 || !parts[0]) throw new Error("Use URL | start seconds | end seconds, or just a URL.");
  let parsed;
  try { parsed = new URL(parts[0]); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("Only valid HTTPS direct video file URLs are accepted.");
  }
  const parseTime = (raw, fallback) => {
    if (raw === undefined || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error("Clip trim times must be non-negative numbers of seconds.");
    return value;
  };
  const startAt = parseTime(parts[1], 0);
  const endAt = parseTime(parts[2], null);
  if (endAt !== null && endAt <= startAt) throw new Error("A clip end time must be later than its start time.");
  return { url: parsed.href, label: parsed.pathname.split("/").pop() || "Internet video", startAt, endAt };
}

function waitForVideoMetadata(video, sourceUrl) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", loaded);
      video.removeEventListener("error", failed);
    };
    const loaded = () => {
      cleanup();
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        reject(new Error("A source has no finite, readable duration."));
      } else resolve(video.duration);
    };
    const failed = () => {
      cleanup();
      reject(new Error("A video source could not be opened. Check the link, format, and CORS permissions."));
    };
    video.addEventListener("loadedmetadata", loaded, { once: true });
    video.addEventListener("error", failed, { once: true });
    video.src = sourceUrl;
    video.load();
  });
}

function drawCompilationFrame(context, canvas, video, title, clipIndex, clipCount) {
  context.fillStyle = "#080a10";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  const gradient = context.createLinearGradient(0, canvas.height * 0.72, 0, canvas.height);
  gradient.addColorStop(0, "rgba(0,0,0,0)");
  gradient.addColorStop(1, "rgba(0,0,0,0.72)");
  context.fillStyle = gradient;
  context.fillRect(0, canvas.height * 0.72, canvas.width, canvas.height * 0.28);
  context.fillStyle = "#fff";
  context.font = "600 24px system-ui, sans-serif";
  context.textAlign = "left";
  context.fillText(title.slice(0, 90), 48, canvas.height - 42, canvas.width - 96);
  context.font = "18px system-ui, sans-serif";
  context.textAlign = "right";
  context.fillText("CLIP " + (clipIndex + 1) + " / " + clipCount, canvas.width - 48, 48);
}

async function renderLongCompilation(sources, title, onProgress) {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context || typeof canvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
    throw new Error("This browser cannot render video locally. Try a recent Safari or desktop Chrome.");
  }
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error("This browser cannot preserve source audio during video export.");
  const audioContext = new AudioContextClass();
  const audioDestination = audioContext.createMediaStreamDestination();
  await audioContext.resume();
  const canvasStream = canvas.captureStream(30);
  const stream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...audioDestination.stream.getAudioTracks()
  ]);
  const mimeType = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"]
    .find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) {
    stream.getTracks().forEach(track => track.stop());
    await audioContext.close();
    throw new Error("This browser does not support an export format with audio.");
  }
  let recorder;
  const chunks = [];
  try {
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000, audioBitsPerSecond: 160_000 });
  } catch {
    stream.getTracks().forEach(track => track.stop());
    await audioContext.close();
    throw new Error("The browser could not start its video encoder.");
  }
  const recording = new Promise((resolve, reject) => {
    recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
    recorder.onerror = () => reject(new Error("The browser's video encoder stopped unexpectedly."));
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
      if (blob.size) resolve(blob);
      else reject(new Error("The video encoder produced an empty file."));
    };
  });
  let completedDuration = 0;
  const totalDuration = sources.reduce((sum, source) => sum + source.duration, 0);
  recorder.start(1000);
  try {
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index];
      const video = document.createElement("video");
      video.preload = "auto";
      video.playsInline = true;
      video.crossOrigin = "anonymous";
      video.controls = false;
      const audioSource = audioContext.createMediaElementSource(video);
      audioSource.connect(audioDestination);
      const duration = await waitForVideoMetadata(video, source.url);
      const startAt = Math.min(source.startAt || 0, Math.max(0, duration - 0.1));
      const endAt = Math.min(source.endAt || duration, duration);
      if (endAt <= startAt) throw new Error("A clip has an invalid trim range.");
      video.currentTime = startAt;
      await new Promise((resolve, reject) => {
        const ready = () => { video.removeEventListener("seeked", ready); resolve(); };
        if (Math.abs(video.currentTime - startAt) < 0.05) resolve();
        else {
          video.addEventListener("seeked", ready, { once: true });
          video.addEventListener("error", () => reject(new Error("A clip could not seek to its start.")), { once: true });
        }
      });
      await video.play();
      onProgress("Stitching clip " + (index + 1) + " of " + sources.length + " · " +
        Math.floor(completedDuration / 60) + ":" + String(Math.floor(completedDuration % 60)).padStart(2, "0") +
        " of " + Math.floor(totalDuration / 60) + ":" + String(Math.floor(totalDuration % 60)).padStart(2, "0") + " rendered…");
      while (!video.ended && video.currentTime < endAt) {
        drawCompilationFrame(context, canvas, video, title, index, sources.length);
        const clipProgress = Math.max(0, Math.min(endAt - startAt, video.currentTime - startAt));
        onProgress("Rendering clip " + (index + 1) + "/" + sources.length + " · " +
          Math.floor((completedDuration + clipProgress) / 60) + ":" +
          String(Math.floor((completedDuration + clipProgress) % 60)).padStart(2, "0") + " / " +
          Math.floor(totalDuration / 60) + ":" + String(Math.floor(totalDuration % 60)).padStart(2, "0"));
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      video.pause();
      drawCompilationFrame(context, canvas, video, title, index, sources.length);
      completedDuration += endAt - startAt;
      audioSource.disconnect();
      video.removeAttribute("src");
      video.load();
    }
    recorder.stop();
    return await recording;
  } catch (error) {
    if (recorder.state !== "inactive") recorder.stop();
    try { await recording; } catch {}
    throw error;
  } finally {
    stream.getTracks().forEach(track => track.stop());
    await audioContext.close();
  }
}

videoCompileForm?.addEventListener("submit", async event => {
  event.preventDefault();
  const files = Array.from(videoCompileFiles?.files || []);
  const urls = (videoCompileUrls?.value || "").split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (files.length + urls.length < 2) {
    if (videoCompileStatus) videoCompileStatus.textContent = "Add at least two video clips to compile.";
    return;
  }
  if (files.length + urls.length > 30) {
    if (videoCompileStatus) videoCompileStatus.textContent = "The first version supports up to 30 clips per compilation.";
    return;
  }
  const sources = [];
  const temporaryUrls = [];
  for (const file of files) {
    const url = URL.createObjectURL(file);
    temporaryUrls.push(url);
    sources.push({ url, label: file.name });
  }
  try {
    for (const value of urls) sources.push(parseVideoSourceLine(value));
  } catch (error) {
    if (videoCompileStatus) videoCompileStatus.textContent = error.message || String(error);
    temporaryUrls.forEach(url => URL.revokeObjectURL(url));
    return;
  }
  if (videoCompileButton) videoCompileButton.disabled = true;
  if (compiledVideo) compiledVideo.hidden = true;
  if (downloadCompiledVideo) downloadCompiledVideo.hidden = true;
  const title = (videoCompileTitle?.value || "Project Freedom compilation").trim().slice(0, 100) || "Project Freedom compilation";
  try {
    if (videoCompileStatus) videoCompileStatus.textContent = "Checking " + sources.length + " video sources and their durations…";
    let totalDuration = 0;
    for (const source of sources) {
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.crossOrigin = "anonymous";
      source.duration = await waitForVideoMetadata(probe, source.url);
      source.startAt = Math.min(source.startAt || 0, source.duration);
      source.endAt = source.endAt === null || source.endAt === undefined
        ? source.duration : Math.min(source.endAt, source.duration);
      if (source.startAt >= source.duration || source.endAt <= source.startAt) {
        throw new Error("The trim range for " + source.label + " falls outside its playable duration.");
      }
      totalDuration += source.endAt - source.startAt;
      probe.removeAttribute("src");
      probe.load();
    }
    if (totalDuration > 30 * 60) throw new Error("This first version supports up to 30 minutes of source footage per export. Split longer projects into parts.");
    if (totalDuration < 1) throw new Error("The selected clips do not contain enough playable footage.");
    if (videoCompileStatus) videoCompileStatus.textContent = "Sources ready. Rendering " + Math.floor(totalDuration / 60) + " minute(s) locally in real time. Keep the page open and connected to power.";
    const blob = await renderLongCompilation(sources, title, message => {
      if (videoCompileStatus) videoCompileStatus.textContent = message;
    });
    if (compiledVideoUrl) URL.revokeObjectURL(compiledVideoUrl);
    compiledVideoUrl = URL.createObjectURL(blob);
    if (compiledVideo) {
      compiledVideo.src = compiledVideoUrl;
      compiledVideo.hidden = false;
    }
    if (downloadCompiledVideo) {
      const extension = blob.type.includes("mp4") ? "mp4" : "webm";
      downloadCompiledVideo.href = compiledVideoUrl;
      downloadCompiledVideo.download = "project-freedom-compilation." + extension;
      downloadCompiledVideo.textContent = "Save compiled video (" + extension.toUpperCase() + ")";
      downloadCompiledVideo.hidden = false;
    }
    if (videoCompileStatus) videoCompileStatus.textContent = "Your " + Math.floor(totalDuration / 60) + " minute compilation is ready. Source clips were stitched in the order provided, with their audio preserved where supported.";
  } catch (error) {
    if (videoCompileStatus) videoCompileStatus.textContent = "Compilation stopped: " + (error.message || String(error));
  } finally {
    temporaryUrls.forEach(url => URL.revokeObjectURL(url));
    if (videoCompileButton) videoCompileButton.disabled = false;
  }
});

function renderFreedomTasks(tasks) {
  freedomTaskList.replaceChildren();
  if (!tasks.length) {
    const empty = document.createElement("p"); empty.className = "muted"; empty.textContent = "No background tasks yet."; freedomTaskList.append(empty); return;
  }
  for (const task of tasks) {
    const card = document.createElement("div"); card.className = "tile";
    const title = document.createElement("b"); title.textContent = task.title;
    const status = document.createElement("span"); status.textContent = "Status: " + task.status;
    const details = document.createElement("p"); details.className = "tiny muted"; details.textContent = task.details || "";
    card.append(title, status, details);
    if (task.output) { const output = document.createElement("p"); output.className = "tiny muted"; output.textContent = "Result: " + task.output; card.append(output); }
    if (task.status === "awaiting_approval") {
      const approve = document.createElement("button"); approve.type = "button"; approve.textContent = "Approve task";
      approve.addEventListener("click", async () => {
        approve.disabled = true;
        try { await freedomWorkerRequest("/tasks/" + encodeURIComponent(task.id) + "/approve", { method: "POST" }); await loadFreedomTasks(); }
        catch (error) { freedomTaskStatus.textContent = error.message || String(error); approve.disabled = false; }
      });
      card.append(approve);
    }
    const leaseExpired = task.status === "running" && Number.isFinite(Date.parse(task.leaseExpiresAt || "")) && Date.parse(task.leaseExpiresAt) <= Date.now();
    if (task.status === "approved_waiting_for_executor" || leaseExpired) {
      const run = document.createElement("button");
      run.type = "button";
      run.textContent = engine ? "Run locally on this iPhone" : "Load local AI to run";
      run.disabled = !engine || localTaskActive || localGenerationActive;
      run.addEventListener("click", () => runFreedomTask(task.id, run));
      card.append(run);
    }
    if (task.status === "running") {
      const running = document.createElement("p"); running.className = "tiny muted"; running.textContent = "A device currently holds the execution lease. Refresh after it finishes or its five-minute lease expires."; card.append(running);
    }
    if (!["completed", "cancelled"].includes(task.status)) {
      const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "secondary"; cancel.textContent = "Cancel task";
      cancel.addEventListener("click", async () => {
        cancel.disabled = true;
        try { await freedomWorkerRequest("/tasks/" + encodeURIComponent(task.id) + "/cancel", { method: "POST" }); if (activeLocalTaskId === task.id) { localTaskCancelled = true; try { await engine?.interruptGenerate(); } catch {} } await loadFreedomTasks(); }
        catch (error) { freedomTaskStatus.textContent = error.message || String(error); cancel.disabled = false; }
      });
      card.append(cancel);
    }
    freedomTaskList.append(card);
  }
}
async function runFreedomTask(taskId, button) {
  if (!engine) { freedomTaskStatus.textContent = "Load the local AI model before running an approved task."; return; }
  if (localGenerationActive || localTaskActive) { freedomTaskStatus.textContent = "Finish the current local AI response before running a queued task."; return; }
  localTaskActive = true;
  activeLocalTaskId = taskId;
  localTaskCancelled = false;
  button.disabled = true;
  $("#send-button").disabled = true;
  $("#unload-model").disabled = true;
  let leaseToken = "";
  try {
    const claim = await freedomWorkerRequest("/tasks/" + encodeURIComponent(taskId) + "/claim", { method: "POST" });
    leaseToken = claim.leaseToken;
    if (!leaseToken) throw new Error("Worker did not return an execution lease.");
    freedomTaskStatus.textContent = "Running approved task on this device. Keep Project Freedom open…";
    freedomLeaseRenewalTimer = setInterval(() => {
      if (!leaseToken) return;
      freedomWorkerRequest("/tasks/" + encodeURIComponent(taskId) + "/renew", { method: "POST", body: { leaseToken } })
        .catch(error => { freedomTaskStatus.textContent = "Task lease renewal failed: " + (error.message || error) + ". The run may not be able to save its result."; });
    }, 60_000);
    const prompt = "Complete this task using your own knowledge and reasoning only. You do not have web access, external tools, or permission to claim external actions. Be explicit about uncertainty and limitations.\n\nTask: " + claim.task.title + "\n\nDetails: " + (claim.task.details || "(none)");
    const result = await engine.chat.completions.create({
      messages: [
        { role: "system", content: "You are Project Freedom's on-device task worker. Produce a useful, self-contained result. Do not claim to browse, access accounts, send messages, edit remote files, or perform actions. This run is limited to local text generation." },
        { role: "user", content: prompt }
      ],
      temperature: 0.3,
      max_tokens: 700
    });
    if (localTaskCancelled) throw new Error("Task was cancelled.");
    const output = result.choices?.[0]?.message?.content;
    if (typeof output !== "string" || !output.trim()) throw new Error("The local model returned an empty result.");
    await freedomWorkerRequest("/tasks/" + encodeURIComponent(taskId) + "/complete", {
      method: "POST", body: { leaseToken, output: output.slice(0, 12000) }
    });
    leaseToken = "";
    freedomTaskStatus.textContent = "Task completed by the local model on this device.";
  } catch (error) {
    if (leaseToken) {
      try {
        await freedomWorkerRequest("/tasks/" + encodeURIComponent(taskId) + "/fail", {
          method: "POST", body: { leaseToken, error: String(error.message || error).slice(0, 1000) }
        });
      } catch {}
    }
    freedomTaskStatus.textContent = "Local task failed: " + (error.message || error);
  } finally {
    if (freedomLeaseRenewalTimer) { clearInterval(freedomLeaseRenewalTimer); freedomLeaseRenewalTimer = null; }
    localTaskActive = false;
    activeLocalTaskId = null;
    localTaskCancelled = false;
    $("#send-button").disabled = !engine;
    $("#unload-model").disabled = !engine;
    await loadFreedomTasks();
  }
}
async function loadFreedomTasks() {
  freedomApiToken = freedomTokenInput?.value.trim() || freedomApiToken;
  freedomTaskStatus.textContent = "Connecting…";
  try {
    const data = await freedomWorkerRequest("/tasks");
    renderFreedomTasks(Array.isArray(data.tasks) ? data.tasks : []);
    freedomTaskStatus.textContent = "Connected. Approve a task, load the local model, and run it here while this page stays open. No external tools are available to the local runner.";
  } catch (error) { freedomTaskStatus.textContent = error.message || String(error); }
}
document.querySelector("#freedom-load-tasks")?.addEventListener("click", loadFreedomTasks);
async function draftLocalActionPlan() {
  const input = document.querySelector("#freedom-plan-request");
  const status = document.querySelector("#freedom-plan-status");
  const button = document.querySelector("#freedom-draft-plan");
  const objective = input?.value.trim();
  if (!objective) { if (status) status.textContent = "Describe what you want planned first."; return; }
  if (!engine) { if (status) status.textContent = "Load the local AI model first."; return; }
  if (!freedomUseAccess?.checked) {
    if (status) status.textContent = "Enable Cloudflare Access sign-in in the task panel first. Proposals must be saved to your per-user account.";
    return;
  }
  if (localPlanningActive || localGenerationActive || localTaskActive) {
    if (status) status.textContent = "The local model is already busy.";
    return;
  }
  localPlanningActive = true;
  if (button) button.disabled = true;
  $("#send-button").disabled = true;
  $("#unload-model").disabled = true;
  if (status) status.textContent = "Planning locally. No tools or network access are available to the model…";
  const tools = [
    "web.search (read_only)", "web.open (read_only)", "file.list (read_only)",
    "file.read (read_only)", "email.search (read_only)", "email.read (read_only)",
    "email.send (consequential)", "message.send (consequential)", "file.write (consequential)",
    "file.delete (consequential)", "purchase.create (consequential)", "payment.submit (consequential)",
    "account.settings.update (consequential)", "content.publish (consequential)"
  ];
  const system = [
    "You are the Project Freedom local planning model. You are planning-only.",
    "You have no tools, network, files, email, or external access. Never claim to have performed an action.",
    "Turn the user's objective into up to 8 small, concrete action proposals. Do not invent missing recipient addresses, account IDs, file paths, payment details, or other sensitive specifics. If a required detail is missing, return an empty actions array and put the question in needs_input.",
    "Only use these exact tool names and risk classes: " + tools.join("; "),
    "Return exactly one JSON object and no markdown: {\"actions\":[{\"tool\":string,\"target\":string,\"parameters\":object,\"scopes\":[string],\"risk\":\"read_only\"|\"consequential\"}],\"needs_input\":string[]}.",
    "Every scopes array must contain the exact tool name as its only entry. Keep each parameters object minimal and valid JSON.",
    "Do not propose payment, purchase, account-setting, publishing, sending, deleting, or writing actions unless the user explicitly requested that exact type of action. Consequential actions always require a separate human approval."
  ].join("\n");
  try {
    const response = await engine.chat.completions.create({
      messages: [{ role: "system", content: system }, { role: "user", content: objective }],
      temperature: 0.1,
      max_tokens: 1400
    });
    const raw = response.choices?.[0]?.message?.content || "";
    const cleaned = raw.trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        !Array.isArray(parsed.actions) || parsed.actions.length > 8 ||
        !Array.isArray(parsed.needs_input || [])) {
      throw new Error("The local model did not return the required action-plan JSON.");
    }
    const toolRisks = {
      "web.search": "read_only", "web.open": "read_only", "file.list": "read_only",
      "file.read": "read_only", "email.search": "read_only", "email.read": "read_only",
      "email.send": "consequential", "message.send": "consequential", "file.write": "consequential",
      "file.delete": "consequential", "purchase.create": "consequential", "payment.submit": "consequential",
      "account.settings.update": "consequential", "content.publish": "consequential"
    };
    const validated = parsed.actions.map((proposal, index) => {
      if (!proposal || typeof proposal !== "object" || Array.isArray(proposal) ||
          !Object.prototype.hasOwnProperty.call(toolRisks, proposal.tool) ||
          typeof proposal.target !== "string" || !proposal.target.trim() || proposal.target.length > 2048 ||
          !proposal.parameters || typeof proposal.parameters !== "object" || Array.isArray(proposal.parameters) ||
          !Array.isArray(proposal.scopes) || proposal.scopes.length !== 1 || proposal.scopes[0] !== proposal.tool ||
          proposal.risk !== toolRisks[proposal.tool]) {
        throw new Error("Proposal " + (index + 1) + " is malformed or uses a tool outside the local planner allowlist.");
      }
      if (JSON.stringify(proposal).length > 32_000) throw new Error("Proposal " + (index + 1) + " is too large.");
      return proposal;
    });
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    let created = 0;
    const failures = [];
    for (const proposal of validated) {
      const body = {
        tool: proposal.tool,
        target: proposal.target,
        parameters: proposal.parameters,
        scopes: proposal.scopes,
        risk: proposal.risk,
        expiresAt
      };
      try {
        await freedomWorkerRequest("/actions", { method: "POST", body });
        created++;
      } catch (error) {
        failures.push(error.message || String(error));
      }
    }
    await loadFreedomActions();
    const questions = parsed.needs_input.slice(0, 5).map(value => String(value).slice(0, 300));
    if (status) status.textContent = created
      ? created + " proposal(s) saved for review; " + failures.length + " rejected. Nothing has been executed." + (questions.length ? " More information needed: " + questions.join(" | ") : "")
      : "No proposals were saved." + (failures.length ? " " + failures.join(" | ") : "") + (questions.length ? " More information needed: " + questions.join(" | ") : " The model may need more specific instructions.");
  } catch (error) {
    if (status) status.textContent = "Could not draft the plan: " + (error.message || error);
  } finally {
    localPlanningActive = false;
    if (button) button.disabled = false;
    $("#send-button").disabled = !engine;
    $("#unload-model").disabled = !engine || localTaskActive || localGenerationActive;
  }
}
document.querySelector("#freedom-draft-plan")?.addEventListener("click", draftLocalActionPlan);
function renderFreedomActions(actions) {
  if (!freedomActionList) return;
  freedomActionList.replaceChildren();
  if (!actions.length) {
    const empty = document.createElement("p");
    empty.className = "tiny muted";
    empty.textContent = "No action proposals yet. The planner/executor is not connected; approving a proposal here will not run it.";
    freedomActionList.append(empty);
    return;
  }
  for (const action of actions) {
    const card = document.createElement("div");
    card.className = "tile";
    const title = document.createElement("b");
    title.textContent = String(action.tool || "Unknown tool") + " · " + String(action.risk || "unclassified");
    const status = document.createElement("span");
    status.textContent = "Status: " + String(action.status || "unknown");
    const target = document.createElement("p");
    target.className = "tiny muted";
    target.textContent = "Target: " + String(action.target || "").slice(0, 2048);
    const parameters = document.createElement("pre");
    parameters.className = "tiny muted";
    try { parameters.textContent = JSON.stringify(action.parameters || {}, null, 2).slice(0, 4000); }
    catch { parameters.textContent = "Parameters unavailable."; }
    card.append(title, status, target, parameters);
    if (action.status === "awaiting_approval") {
      const approve = document.createElement("button");
      approve.type = "button";
      approve.textContent = action.risk === "consequential" ? "Review and approve" : "Approve read-only action";
      approve.addEventListener("click", async () => {
        const explicitConfirmation = action.risk === "consequential";
        if (explicitConfirmation && !window.confirm(
          "Approve this exact consequential action?\n\nTool: " + action.tool +
          "\nTarget: " + action.target +
          "\nParameters: " + JSON.stringify(action.parameters || {}).slice(0, 1500) +
          "\n\nThis records your approval but does not execute the action. A separate executor is not connected yet."
        )) return;
        approve.disabled = true;
        try {
          await freedomWorkerRequest("/actions/" + encodeURIComponent(action.id) + "/approve", {
            method: "POST", body: { explicitConfirmation }
          });
          await loadFreedomActions();
        } catch (error) {
          if (freedomTaskStatus) freedomTaskStatus.textContent = error.message || String(error);
          approve.disabled = false;
        }
      });
      card.append(approve);
    }
    if (["awaiting_approval", "approved_waiting_for_executor"].includes(action.status)) {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "secondary";
      cancel.textContent = "Cancel proposal";
      cancel.addEventListener("click", async () => {
        cancel.disabled = true;
        try {
          await freedomWorkerRequest("/actions/" + encodeURIComponent(action.id) + "/cancel", { method: "POST" });
          await loadFreedomActions();
        } catch (error) {
          if (freedomTaskStatus) freedomTaskStatus.textContent = error.message || String(error);
          cancel.disabled = false;
        }
      });
      card.append(cancel);
    }
    if (action.status === "approved_waiting_for_executor") {
      const note = document.createElement("p");
      note.className = "tiny muted";
      note.textContent = "Approved and waiting for an executor. No external action has been performed.";
      card.append(note);
    }
    freedomActionList.append(card);
  }
}
async function loadFreedomActions() {
  if (freedomActionList) freedomActionList.textContent = "Loading action proposals…";
  try {
    const data = await freedomWorkerRequest("/actions");
    renderFreedomActions(Array.isArray(data.actions) ? data.actions : []);
  } catch (error) {
    if (freedomActionList) freedomActionList.textContent = "Could not load action proposals: " + (error.message || error);
  }
}
document.querySelector("#freedom-load-actions")?.addEventListener("click", loadFreedomActions);
async function loadFreedomAudit() {
  if (freedomAuditList) freedomAuditList.textContent = "Loading recent activity…";
  try {
    const data = await freedomWorkerRequest("/audit");
    const events = Array.isArray(data.events) ? data.events : [];
    freedomAuditList.textContent = events.length
      ? events.map(event => {
          const when = new Date(event.timestamp).toLocaleString();
          return when + "  " + event.entityType + "." + event.event +
            "  " + event.status + "  " + event.entityId;
        }).join("\n")
      : "No recent activity recorded.";
  } catch (error) {
    if (freedomAuditList) freedomAuditList.textContent = "Could not load activity: " + (error.message || error);
  }
}
document.querySelector("#freedom-load-audit")?.addEventListener("click", loadFreedomAudit);
function syncFreedomAuthMode() {
  freedomApiToken = "";
  if (freedomTokenInput) {
    freedomTokenInput.value = "";
    freedomTokenInput.disabled = Boolean(freedomUseAccess?.checked);
  }
  if (freedomDeleteTaskData) freedomDeleteTaskData.disabled = !Boolean(freedomUseAccess?.checked);
  if (freedomExportData) freedomExportData.disabled = !Boolean(freedomUseAccess?.checked);
  if (freedomTaskStatus) {
    freedomTaskStatus.textContent = Boolean(freedomUseAccess?.checked)
      ? "Cloudflare Access mode selected. The API must be protected by an Access application and use the same-site cookie/session configuration."
      : "Single-user prototype token mode selected. Do not share this API across users.";
  }
}
freedomUseAccess?.addEventListener("change", syncFreedomAuthMode);
syncFreedomAuthMode();

memohSecureBridge?.addEventListener("change", () => {
  if (memohSecureBridge.checked) {
    sessionStorage.setItem(memohSecureBridgeKey, "1");
    sessionStorage.removeItem(memohTokenKey);
    sessionStorage.removeItem(memohBaseKey);
    clearMemohConnection("Secure bridge selected. Sign in to Cloudflare Access, then connect your Memoh account.");
    if (freedomUseAccess) freedomUseAccess.checked = true;
    syncFreedomAuthMode();
    if (memohBaseInput) memohBaseInput.disabled = true;
    if (memohStatus) memohStatus.textContent = "Secure bridge selected. Sign in to Cloudflare Access, then connect your Memoh account.";
    syncMemohLaunchButton();
  } else {
    if (memohSecureConnected) {
      memohSecureBridge.checked = true;
      sessionStorage.setItem(memohSecureBridgeKey, "1");
      if (memohStatus) memohStatus.textContent = "Disconnect the server-side Memoh session before switching to direct development mode.";
      return;
    }
    sessionStorage.removeItem(memohSecureBridgeKey);
    if (memohBaseInput) memohBaseInput.disabled = false;
    memohSecureBase = "";
    syncMemohLaunchButton();
  }
});

async function restoreMemohSecureBridge() {
  if (!memohSecureBridge?.checked) return;
  sessionStorage.removeItem(memohTokenKey);
  sessionStorage.removeItem(memohBaseKey);
  if (freedomUseAccess) freedomUseAccess.checked = true;
  syncFreedomAuthMode();
  if (memohBaseInput) memohBaseInput.disabled = true;
  try {
    const status = await freedomWorkerRequest("/memoh/session");
    memohSecureConnected = Boolean(status.connected && typeof status.baseUrl === "string");
    memohSecureBase = memohSecureConnected ? status.baseUrl : "";
    syncMemohLaunchButton();
    if (memohSecureConnected) {
      await loadMemohBots();
    } else if (memohStatus) {
      memohStatus.textContent = "Secure bridge is ready. Connect your Memoh account.";
    }
  } catch (error) {
    if (memohStatus) memohStatus.textContent = "Secure bridge unavailable: " + (error.message || error);
  }
}
if (memohSecureBridge?.checked) restoreMemohSecureBridge();

document.querySelector("#freedom-access-login")?.addEventListener("click", () => {
  if (!freedomUseAccess?.checked) {
    if (freedomTaskStatus) freedomTaskStatus.textContent = "Enable Cloudflare Access sign-in first.";
    return;
  }
  try {
    const base = freedomWorkerBase();
    window.open(base + "/cdn-cgi/access/login", "_blank", "noopener,noreferrer");
  } catch (error) {
    if (freedomTaskStatus) freedomTaskStatus.textContent = error.message || String(error);
  }
});
freedomExportData?.addEventListener("click", async () => {
  if (!freedomUseAccess?.checked) return;
  freedomExportData.disabled = true;
  if (freedomTaskStatus) freedomTaskStatus.textContent = "Preparing your personal data export…";
  try {
    const data = await freedomWorkerRequest("/account/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "project-freedom-export-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (freedomTaskStatus) freedomTaskStatus.textContent = "Server data export prepared. It includes retained tasks, actions, audit events, and Memoh connection metadata; it excludes local chat/notes, Memoh chat history, provider credentials, and bearer tokens.";
  } catch (error) {
    if (freedomTaskStatus) freedomTaskStatus.textContent = error.message || String(error);
  } finally {
    freedomExportData.disabled = !Boolean(freedomUseAccess?.checked);
  }
});
freedomDeleteTaskData?.addEventListener("click", async () => {
  if (!freedomUseAccess?.checked) return;
  if (!window.confirm("Delete all Project Freedom server data for this Cloudflare Access account, including tasks, actions, audit history, and the saved encrypted Memoh session? This does not delete local browser chat/notes, your Memoh account, Memoh chat history, or provider credentials.")) return;
  freedomDeleteTaskData.disabled = true;
  if (freedomTaskStatus) freedomTaskStatus.textContent = "Deleting your Freedom account data…";
  try {
    await freedomWorkerRequest("/account/data", { method: "DELETE" });
    renderFreedomTasks([]);
    if (freedomAuditList) freedomAuditList.textContent = "No activity recorded.";
    clearMemohConnection("Project Freedom account data deleted. Reconnect Memoh to continue.");
    if (freedomTaskStatus) freedomTaskStatus.textContent = "Your Project Freedom server data and saved Memoh session were deleted. Local browser chat/notes, your Memoh account, Memoh chat history, and provider credentials were not deleted or revoked.";
  } catch (error) {
    if (freedomTaskStatus) freedomTaskStatus.textContent = error.message || String(error);
  } finally {
    freedomDeleteTaskData.disabled = !Boolean(freedomUseAccess?.checked);
  }
});
document.querySelector("#freedom-clear-token")?.addEventListener("click", () => {
  freedomApiToken = "";
  if (freedomTokenInput) freedomTokenInput.value = "";
  freedomTaskList?.replaceChildren();
  if (freedomTaskStatus) freedomTaskStatus.textContent = "Worker token cleared from this page.";
});
document.querySelector("#freedom-create-task")?.addEventListener("click", async () => {
  const title = document.querySelector("#freedom-task-title")?.value.trim() || "";
  const details = document.querySelector("#freedom-task-details")?.value || "";
  if (!title) { freedomTaskStatus.textContent = "Enter a task title."; return; }
  const button = document.querySelector("#freedom-create-task"); button.disabled = true;
  const payload = { title, details };
  if (!freedomPendingCreate || JSON.stringify(freedomPendingCreate.payload) !== JSON.stringify(payload)) {
    freedomPendingCreate = { key: crypto.randomUUID(), payload };
  }
  try {
    await freedomWorkerRequest("/tasks", { method: "POST", body: payload, idempotencyKey: freedomPendingCreate.key });
    freedomPendingCreate = null;
    document.querySelector("#freedom-task-title").value = "";
    document.querySelector("#freedom-task-details").value = "";
    await loadFreedomTasks();
  } catch (error) { freedomTaskStatus.textContent = error.message || String(error); }
  finally { button.disabled = false; }
});


// Universal assistant composer: route plain-language requests to existing tools.
(() => {
  const form = document.querySelector("#unified-form");
  const input = document.querySelector("#unified-input");
  const send = document.querySelector("#unified-send");
  const thread = document.querySelector("#unified-messages");
  const status = document.querySelector("#unified-status");
  const results = document.querySelector("#unified-results");
  const fileInput = document.querySelector("#unified-files");
  const photoInput = document.querySelector("#unified-photos");
  const photoButton = document.querySelector("#unified-photos-button");
  const filesButton = document.querySelector("#unified-files-button");
  const fileStatus = document.querySelector("#unified-files-status");
  if (!form || !input || !thread || !results) return;
  const defaultFileStatus = "Photos are analyzed only by your configured PocketPal local model. Files opens text documents from Files, Downloads, and iCloud Drive.";
  photoButton?.addEventListener("click", () => photoInput?.click());
  filesButton?.addEventListener("click", () => fileInput?.click());
  photoInput?.addEventListener("change", () => {
    const selected = Array.from(photoInput.files || []);
    if (fileStatus) fileStatus.textContent = selected.length
      ? selected.length + " photo(s) selected. They will be processed locally by PocketPal; they will not be uploaded to cloud chat."
      : defaultFileStatus;
  });
  fileInput?.addEventListener("change", () => {
    const selected = Array.from(fileInput.files || []);
    form.classList.toggle("has-files", selected.length > 0);
    if (fileStatus) fileStatus.textContent = selected.length
      ? "Attached: " + selected.map(file => file.name).join(", ")
      : (photoInput?.files?.length ? photoInput.files.length + " photo(s) selected for PocketPal local vision." : defaultFileStatus);
  });

  // The unified conversation hosts the cloud-agent transcript; connection controls remain in Explore.
  if (cloudAgentMessages && !thread.contains(cloudAgentMessages)) {
    thread.append(cloudAgentMessages);
    cloudAgentMessages.style.maxHeight = "none";
    cloudAgentMessages.style.minHeight = "0";
    cloudAgentMessages.style.margin = "0";
  }

  async function preparePocketPalPhoto(file) {
    if (!file || !/^image\/(?:jpeg|png|webp|heic|heif)$/i.test(file.type || "")) {
      throw new Error("Choose a JPEG, PNG, WebP, or iPhone HEIC photo.");
    }
    if (typeof createImageBitmap !== "function") {
      throw new Error("This browser cannot safely resize photos for the local model.");
    }
    const bitmap = await createImageBitmap(file);
    try {
      const maxDimension = 1024;
      const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Could not prepare the selected photo.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const dataURI = canvas.toDataURL("image/jpeg", 0.72);
      if (dataURI.length > 2_100_000) throw new Error("A selected photo is too large after compression. Choose a smaller image.");
      return dataURI;
    } finally {
      bitmap.close?.();
    }
  }

  function say(role, message) {
    const bubble = document.createElement("div");
    bubble.className = "bubble " + role;
    bubble.textContent = message;
    thread.append(bubble);
    if (role === "user") document.querySelector("#chat")?.classList.add("has-messages");
    thread.scrollTop = thread.scrollHeight;
    return bubble;
  }
  function showResult(node) {
    if (!node || results.contains(node)) return;
    results.append(node);
    node.hidden = false;
  }
  function watchResult(mediaId, linkId, statusId, label) {
    const media = document.getElementById(mediaId);
    const link = document.getElementById(linkId);
    const sourceStatus = document.getElementById(statusId);
    if (sourceStatus && typeof MutationObserver !== "undefined") {
      new MutationObserver(() => {
        if (sourceStatus.textContent.trim()) status.textContent = label + ": " + sourceStatus.textContent.trim();
      }).observe(sourceStatus, { childList: true, characterData: true, subtree: true });
    }
    if (media && typeof MutationObserver !== "undefined") {
      new MutationObserver(() => {
        if (!media.hidden && (media.src || media.getAttribute("src"))) showResult(media);
      }).observe(media, { attributes: true, attributeFilter: ["src", "hidden"] });
    }
    if (link && typeof MutationObserver !== "undefined") {
      new MutationObserver(() => {
        if (!link.hidden && link.href) showResult(link);
      }).observe(link, { attributes: true, attributeFilter: ["href", "hidden"] });
    }
  }
  watchResult("generated-image", "download-generated-image", "image-gen-status", "Image");
  watchResult("generated-video", "download-generated-video", "video-gen-status", "Video");
  watchResult("compiled-video", "download-compiled-video", "video-compile-status", "Compilation");

  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    form.requestSubmit();
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 180) + "px";
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const request = input.value.trim();
    const selectedFiles = Array.from(fileInput?.files || []);
    const selectedPhotos = Array.from(photoInput?.files || []);
    if (!request && !selectedFiles.length && !selectedPhotos.length) return;
    if (send) send.disabled = true;
    status.textContent = selectedFiles.length ? "Reading your text files on this device…" : "Choosing the best available tool…";
    let message = request;
    if (selectedFiles.length) {
      try {
        const attachments = await readTextAttachments(selectedFiles);
        message = (request || "Please analyze the attached files and summarize their contents.") + attachments.context;
        if (message.length > 12_000) throw new Error("The request and attachments exceed the 12,000-character cloud message limit. Shorten your request or choose smaller files.");
      } catch (error) {
        status.textContent = error.message || "The selected files could not be attached.";
        if (send) send.disabled = false;
        return;
      }
    }
    if (selectedPhotos.length) {
      if (!pocketPalActive()) {
        status.textContent = "To analyze photos privately, enable PocketPal and load a vision-capable model in Explore. Photos are not sent to cloud chat.";
        if (send) send.disabled = false;
        return;
      }
      try {
        if (selectedPhotos.length > 4) throw new Error("Choose no more than four photos at once.");
        const imageParts = await Promise.all(selectedPhotos.map(preparePocketPalPhoto));
        const content = [
          { type: "text", text: message || "Please describe and analyze the attached photo(s)." },
          ...imageParts.map(url => ({ type: "image_url", image_url: { url } }))
        ];
        const settings = readPocketPalSettings();
        const pocketPalHost = new URL(settings.baseUrl).hostname.toLowerCase();
        if (!["localhost", "127.0.0.1", "[::1]"].includes(pocketPalHost)) {
          throw new Error("For photo privacy, PocketPal must run on this same device (localhost/127.0.0.1). Remote endpoints are blocked for image attachments.");
        }
        const result = await createPocketPalChatCompletion(
          settings.baseUrl,
          pocketPalApiKey(),
          [{ role: "user", content }],
          { max_tokens: 700, temperature: 0.7 }
        );
        say("user", message || "Please analyze the attached photo(s).");
        say("assistant", result.content);
        status.textContent = "Answered by " + result.model + " through PocketPal. Photo data was sent only to your configured PocketPal endpoint; no cloud fallback was used.";
        input.value = "";
        if (fileInput) fileInput.value = "";
        if (photoInput) photoInput.value = "";
        if (fileStatus) fileStatus.textContent = defaultFileStatus;
      } catch (error) {
        status.textContent = "Local photo analysis failed: " + (error.message || String(error)) + ". No cloud fallback was attempted.";
      } finally {
        if (send) send.disabled = false;
      }
      return;
    }
    input.value = "";
    if (fileInput) fileInput.value = "";
    if (photoInput) photoInput.value = "";
    if (fileStatus) fileStatus.textContent = defaultFileStatus;
    const intent = selectedFiles.length ? "chat" : classifyUnifiedRequest(request);
    if (intent === "image") {
      say("user", request);
      if (imageGenerationPrompt) imageGenerationPrompt.value = request;
      status.textContent = "Sending this to image generation…";
      if (imageGenerationForm) imageGenerationForm.requestSubmit();
      else say("assistant", "Image generation is not available in this version.");
    } else if (intent === "compile") {
      say("user", request);
      const urls = request.match(/https:\/\/[^\s]+/g) || [];
      if (videoCompileUrls && urls.length) videoCompileUrls.value = urls.join("\n");
      if (videoCompileTitle) videoCompileTitle.value = "Project Freedom video compilation";
      status.textContent = urls.length >= 2
        ? "Preparing your video compilation…"
        : "To compile videos, include at least two direct HTTPS MP4/WebM file links, or add video files under Advanced controls.";
      if (urls.length >= 2 || videoCompileFiles?.files?.length) videoCompileForm?.requestSubmit();
    } else if (intent === "video") {
      say("user", request);
      if (videoGenerationPrompt) videoGenerationPrompt.value = request;
      status.textContent = "Sending this to video creation…";
      if (videoGenerationForm) videoGenerationForm.requestSubmit();
      else say("assistant", "Video creation is not available in this version.");
    } else {
      if (cloudAgentInput) cloudAgentInput.value = message;
      status.textContent = selectedFiles.length ? "Sending your request and attached text to the cloud AI agent…" : "Sending your request to the cloud AI agent…";
      if (cloudAgentForm) cloudAgentForm.requestSubmit();
      else {
        say("user", message);
        say("assistant", "The cloud agent is not available in this build.");
      }
    }
    if (send) send.disabled = false;
  });
})();
