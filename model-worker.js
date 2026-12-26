import { loadVerifiedWebLLM } from "./core/verified-module.js";

const webllm = await loadVerifiedWebLLM();
const handler = new webllm.WebWorkerMLCEngineHandler();
self.onmessage = event => handler.onmessage(event);
