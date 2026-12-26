import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, open, readFile } from "node:fs/promises";
import { hostname, networkInterfaces, homedir } from "node:os";
import path from "node:path";
import { createFreedomDesktopRuntime } from "./freedom-runtime.js";
import { createDockerSandboxAdapter } from "./docker-sandbox-adapter.js";
import { createNodeOwnedGGUFModelAdapter } from "./owned-gguf-model-adapter.js";
import { readOwnedGGUFModelConfiguration } from "./owned-gguf-model-config.js";
import { createWindowsSandboxAdapter } from "./windows-sandbox.js";
import { ensureDesktopCertificate } from "./certificate-manager.js";

const bundledOpenSSL = path.join(path.dirname(process.execPath), "openssl.exe");
if (process.platform === "win32" && existsSync(bundledOpenSSL)) {
  process.env.FREEDOM_OPENSSL_PATH = bundledOpenSSL;
  const bundledOpenSSLConfig = path.join(path.dirname(process.execPath), "openssl.cnf");
  if (existsSync(bundledOpenSSLConfig)) process.env.OPENSSL_CONF = bundledOpenSSLConfig;
}

const dataDirectory = path.join(homedir(), ".project-freedom");
await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
await chmod(dataDirectory, 0o700);

async function loadOwnerToken() {
  const file = path.join(dataDirectory, "owner-token");
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Owner token path must be a regular file, not a symlink.");
    const value = (await readFile(file, "utf8")).trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error("The stored owner token is invalid; refusing to replace it automatically.");
    await chmod(file, 0o600);
    return { value, created: false, file };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const value = randomBytes(32).toString("base64url");
  const handle = await open(file, "wx", 0o600);
  try { await handle.writeFile(value + "\n", "utf8"); }
  finally { await handle.close(); }
  await chmod(file, 0o600);
  return { value, created: true, file };
}

function networkAddresses() {
  const values = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.internal) continue;
      const rawAddress = entry.address.split("%")[0];
      const isIPv6 = entry.family === "IPv6" || entry.family === 6;
      const address = isIPv6 ? "[" + rawAddress + "]" : rawAddress;
      values.push(address);
    }
  }
  return [...new Set(values)];
}

const port = Number(process.env.FREEDOM_DESKTOP_PORT || 8765);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("FREEDOM_DESKTOP_PORT must be between 1 and 65535.");
const certificate = await ensureDesktopCertificate({ directory: path.join(dataDirectory, "tls") });
const owner = await loadOwnerToken();
const configuredOrigins = (process.env.FREEDOM_DESKTOP_ALLOWED_ORIGINS || "https://nappyhammer.github.io")
  .split(",").map(value => value.trim()).filter(Boolean);
const projectDirectory = process.env.FREEDOM_PROJECT_DIRECTORY?.trim();
const sandboxImage = process.env.FREEDOM_SANDBOX_IMAGE_ID?.trim();
const swiftSandboxImage = process.env.FREEDOM_SWIFT_SANDBOX_IMAGE_ID?.trim();
if ((sandboxImage || swiftSandboxImage) && !projectDirectory) {
  throw new Error("Sandbox image configuration requires an explicitly selected FREEDOM_PROJECT_DIRECTORY.");
}
if (swiftSandboxImage && !sandboxImage) {
  throw new Error("FREEDOM_SWIFT_SANDBOX_IMAGE_ID also requires FREEDOM_SANDBOX_IMAGE_ID.");
}
const sandbox = sandboxImage
  ? createDockerSandboxAdapter({
      image: sandboxImage,
      ...(swiftSandboxImage ? { swiftImage: swiftSandboxImage } : {})
    })
  : process.platform === "win32"
    ? createWindowsSandboxAdapter()
    : undefined;
const ggufConfiguration = readOwnedGGUFModelConfiguration(process.env);
const ownedModelAdapter = ggufConfiguration
  ? await createNodeOwnedGGUFModelAdapter(ggufConfiguration)
  : undefined;
const runtime = createFreedomDesktopRuntime({
  memoryDirectory: path.join(dataDirectory, "memory"),
  host: "0.0.0.0",
  port,
  allowRemote: true,
  token: owner.value,
  allowedOrigins: configuredOrigins,
  tlsOptions: { key: certificate.key, cert: certificate.cert },
  ...(ownedModelAdapter ? { ownedModelAdapter } : {}),
  ...(sandbox ? { sandbox } : {}),
  ...(projectDirectory ? { projectDirectory } : {}),
  independenceMode: process.env.FREEDOM_INDEPENDENCE_MODE === "1",
  grantedPermissions: (process.env.FREEDOM_GRANTED_PERMISSIONS || "")
    .split(",").map(permission => permission.trim()).filter(Boolean),
  ...(process.env.FREEDOM_MODEL ? {
    modelEndpoint: process.env.FREEDOM_MODEL_ENDPOINT || "http://127.0.0.1:11434/v1",
    model: process.env.FREEDOM_MODEL
  } : {})
});
const address = await runtime.start();
console.log("\nProject Freedom desktop host is running.");
const dashboardUrl = "https://localhost:" + address.port;
console.log("Dashboard: " + dashboardUrl);
if (process.platform === "win32" && process.env.FREEDOM_NO_OPEN_BROWSER !== "1") {
  const browser = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", dashboardUrl], { detached: true, stdio: "ignore", windowsHide: true });
  browser.unref();
}
for (const host of networkAddresses()) console.log("iPhone / LAN: https://" + host + ":" + address.port);
console.log("Desktop name: " + hostname());
console.log("Certificate SHA-256: " + runtime.certificateFingerprint);
console.log("Private data directory: " + dataDirectory);
if (ownedModelAdapter) {
  console.log("Freedom-owned local GGUF model registered: " + ownedModelAdapter.manifest.displayName);
}
console.log("Owner token file: " + owner.file);
if (owner.created) console.log("OWNER TOKEN (copy it now; it will not be shown again): " + owner.value);
console.log("Pairing requires the iPhone and desktop to be on a reachable network. Allow this app through your OS firewall if prompted; no firewall rules are changed automatically.");
console.log("Press Ctrl+C to stop the desktop host.\n");

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await runtime.close();
  process.exit(0);
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
