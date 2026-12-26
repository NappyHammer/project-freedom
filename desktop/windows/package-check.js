import { access, readFile } from "node:fs/promises";
import path from "node:path";

const required = [
  "desktop/start.js",
  "desktop/windows/launcher.cs",
  "desktop/freedom-runtime.js",
  "desktop/certificate-manager.js",
  "desktop/runtime.js",
  "desktop/dashboard.html",
  "desktop/dashboard.js",
  "desktop/dashboard.css",
  "desktop/qrcode.js",
  "desktop/THIRD-PARTY-NOTICES.md",
  "desktop-connect.html",
  "desktop-connect.js",
  "core/desktop-trust-session.js",
  "core/memory-store.js",
  "core/node-file-memory-adapter.js",
  "core/model-runtime.js",
  "core/capability-registry.js",
  "core/task-orchestrator.js"
];

for (const file of required) {
  await access(path.resolve(file));
  const source = await readFile(file, "utf8");
  if (!source.trim()) throw new Error("Required packaging input is empty: " + file);
}
console.log("Windows packaging inputs are present.");
