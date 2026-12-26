import { access, readFile } from "node:fs/promises";
import path from "node:path";

const required = [
  "desktop/start.js",
  "desktop/windows-sandbox.js",
  "desktop/model-development-stages.js",
  "desktop/project-inspector.js",
  "desktop/patch-workspace.js",
  "desktop/sandboxed-test-runner.js",
  "desktop/development-learning-store.js",
  "desktop/pairing-manager.js",
  "desktop/pairing-device-store.js",
  "desktop/docker-sandbox-adapter.js",
  "desktop/owned-gguf-model-config.js",
  "desktop/windows/launcher.cs",
  "desktop/freedom-runtime.js",
  "desktop/certificate-manager.js",
  "desktop/runtime.js",
  "desktop/dashboard.html",
  "desktop/dashboard.js",
  "desktop/dashboard.css",
  "core/memory-store.js",
  "core/node-file-memory-adapter.js",
  "core/model-runtime.js",
  "desktop/owned-gguf-model-adapter.js",
  "core/gguf-model-loader.js",
  "core/gguf-tensor-decoder.js",
  "core/llama-transformer.js",
  "core/owned-gguf-llama-backend.js",
  "core/owned-gguf-llama-engine.js",
  "core/owned-inference-engine.js",
  "core/owned-sentencepiece-tokenizer.js",
  "core/tensor-ops.js",
  "core/capability-registry.js",
  "core/agent-loop.js",
  "core/task-orchestrator.js"
];

for (const file of required) {
  await access(path.resolve(file));
  const source = await readFile(file, "utf8");
  if (!source.trim()) throw new Error("Required packaging input is empty: " + file);
}
console.log("Windows packaging inputs are present.");
