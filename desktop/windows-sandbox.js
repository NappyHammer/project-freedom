import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_OUTPUT_DIRECTORY_BYTES = 1024 * 1024;
const MAX_OUTPUT_ENTRIES = 10_000;
const MAX_OUTPUT_DEPTH = 16;
const MAX_TIMEOUT_MS = 300_000;
const SANDBOX_WORKSPACE = "C:\\FreedomWorkspace";
const SANDBOX_NODE = "C:\\FreedomNode";
const SANDBOX_RUNNER = "C:\\FreedomRunner";
const SANDBOX_OUTPUT = "C:\\FreedomOutput";

function xmlEscape(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function safeRelativePath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") ||
      value.includes("\\") || value.includes("\0") || /[\u0000-\u001f]/.test(value)) return false;
  return value.split("/").every(part => part && part !== "." && part !== ".." &&
    !part.includes(":") && !part.startsWith("-") && !/[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part));
}
function validateRequest(request, expectedNodeExecutable) {
  if (!request || request.executable !== expectedNodeExecutable ||
      typeof request.cwd !== "string" || request.cwd !== request.filesystemScope ||
      !Array.isArray(request.readOnlyPaths) || request.readOnlyPaths.length !== 1 ||
      request.readOnlyPaths[0] !== request.filesystemScope ||
      !Array.isArray(request.writablePaths) || request.writablePaths.length !== 0 ||
      request.networkAccess !== false ||
      !request.environment || typeof request.environment !== "object" ||
      Object.keys(request.environment).length !== 0 ||
      !Number.isInteger(request.timeoutMs) || request.timeoutMs < 1000 ||
      request.timeoutMs > MAX_TIMEOUT_MS ||
      !Number.isInteger(request.maxOutputBytes) || request.maxOutputBytes < 1 ||
      request.maxOutputBytes > MAX_OUTPUT_BYTES ||
      (request.signal !== undefined && typeof request.signal?.addEventListener !== "function") ||
      !Array.isArray(request.args) || request.args.length < 2 || request.args.length > 101) {
    throw new TypeError("The Windows sandbox accepts only a bounded, read-only workspace verification request.");
  }
  const [mode, ...files] = request.args;
  if (!["--test", "--check"].includes(mode) || !files.length ||
      (mode === "--check" && files.length !== 1) ||
      files.some(file => !safeRelativePath(file) || path.extname(file).toLowerCase() !== ".js" ||
        (mode === "--test" && !/(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|\.(?:test|spec)\.js$/i.test(file)))) {
    throw new TypeError("The Windows sandbox accepts only fixed Node test and syntax-check profiles.");
  }
}

export function buildWindowsSandboxConfiguration({
  workspaceHostPath, nodeHostPath, runnerHostPath, outputHostPath
} = {}) {
  for (const value of [workspaceHostPath, nodeHostPath, runnerHostPath, outputHostPath]) {
    if (typeof value !== "string" || !value.trim() || /[\r\n\0]/.test(value)) {
      throw new TypeError("Windows Sandbox mappings require explicit local directory paths.");
    }
  }
  const mapping = (host, guest, readOnly) =>
    "<MappedFolder><HostFolder>" + xmlEscape(host) + "</HostFolder>" +
    "<SandboxFolder>" + guest + "</SandboxFolder><ReadOnly>" +
    (readOnly ? "true" : "false") + "</ReadOnly></MappedFolder>";
  return [
    "<Configuration>",
    "<VGpu>Disable</VGpu>",
    "<Networking>Disable</Networking>",
    "<ClipboardRedirection>Disable</ClipboardRedirection>",
    "<PrinterRedirection>Disable</PrinterRedirection>",
    "<AudioInput>Disable</AudioInput>",
    "<VideoInput>Disable</VideoInput>",
    "<ProtectedClient>Enable</ProtectedClient>",
    "<MemoryInMB>2048</MemoryInMB>",
    "<MappedFolders>",
    mapping(workspaceHostPath, SANDBOX_WORKSPACE, true),
    mapping(nodeHostPath, SANDBOX_NODE, true),
    mapping(runnerHostPath, SANDBOX_RUNNER, true),
    mapping(outputHostPath, SANDBOX_OUTPUT, false),
    "</MappedFolders>",
    "<LogonCommand><Command>powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\\FreedomRunner\\run.ps1</Command></LogonCommand>",
    "</Configuration>"
  ].join("");
}

const GUEST_RUNNER = "import { spawn } from \"node:child_process\";\nimport fs from \"node:fs/promises\";\nconst request = JSON.parse(await fs.readFile(process.argv[2], \"utf8\"));\nconst limit = request.maxOutputBytes;\nlet stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), timedOut = false;\nfunction append(current, chunk) {\n  const remaining = Math.max(0, limit - current.length);\n  return remaining ? Buffer.concat([current, chunk.subarray(0, remaining)]) : current;\n}\nfunction text(buffer) {\n  const value = buffer.toString(\"utf8\");\n  return buffer.length >= limit ? value + \"\\n[output truncated]\" : value;\n}\nlet exitCode = 1;\ntry {\n  const child = spawn(process.execPath, [\n    \"--v8-pool-size=2\", \"--max-old-space-size=1024\", ...request.args\n  ], {\n    cwd: request.cwd, windowsHide: true,\n    env: {\n      SystemRoot: process.env.SystemRoot || \"C:\\\\Windows\",\n      WINDIR: process.env.WINDIR || \"C:\\\\Windows\",\n      PATH: process.env.PATH || \"C:\\\\Windows\\\\System32;C:\\\\FreedomNode\",\n      TEMP: \"C:\\\\FreedomOutput\\\\tmp\",\n      TMP: \"C:\\\\FreedomOutput\\\\tmp\"},\n    stdio: [\"ignore\", \"pipe\", \"pipe\"]\n  });\n  child.stdout.on(\"data\", chunk => { stdout = append(stdout, chunk); });\n  child.stderr.on(\"data\", chunk => { stderr = append(stderr, chunk); });\n  const timer = setTimeout(() => { timedOut = true; child.kill(); }, request.timeoutMs);\n  exitCode = await new Promise(resolve => {\n    child.once(\"error\", error => {\n      stderr = append(stderr, Buffer.from(\"Sandboxed Node process could not start: \" + error.message));\n      resolve(127);\n    });\n    child.once(\"close\", code => resolve(Number.isInteger(code) ? code : 1));\n  });\n  clearTimeout(timer);\n} catch (error) {\n  stderr = append(stderr, Buffer.from(\"Sandboxed verification failed: \" + error.message));\n}\nawait fs.writeFile(request.resultPath, JSON.stringify({\n  exitCode: timedOut ? 124 : exitCode, timedOut,\n  stdout: text(stdout), stderr: text(stderr)\n}), { encoding: \"utf8\" });\n";
const GUEST_SCRIPT = "$ErrorActionPreference = \"Stop\"\ntry {\n  & \"C:\\FreedomNode\\node.exe\" \"C:\\FreedomRunner\\runner.mjs\" \"C:\\FreedomRunner\\request.json\"\n} finally {\n  shutdown.exe /s /t 0\n}\n";
function isRegularFile(stat) { return stat.isFile() && !stat.isSymbolicLink(); }
async function directoryBytes(directory, depth = 0, budget = { entries: 0 }) {
  if (depth > MAX_OUTPUT_DEPTH) return Number.POSITIVE_INFINITY;
  let total = 0;
  const entries = await fs.readdir(directory, { withFileTypes: true });
  if (budget.entries > MAX_OUTPUT_ENTRIES - entries.length) return Number.POSITIVE_INFINITY;
  budget.entries += entries.length;
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink()) return Number.POSITIVE_INFINITY;
    if (stat.isDirectory()) total += await directoryBytes(target, depth + 1, budget);
    else if (stat.isFile()) total += stat.size;
    if (total > MAX_OUTPUT_DIRECTORY_BYTES) return total;
  }
  return total;
}

/** Runs fixed verification profiles in a disposable, network-disabled Windows VM. */
export function createWindowsSandboxAdapter({
  platform = process.platform,
  sandboxExecutable = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsSandbox.exe"),
  nodeExecutable = process.execPath,
  exists = existsSync,
  spawnProcess = spawn
} = {}) {
  if (platform !== "win32" || !exists(sandboxExecutable) || !exists(nodeExecutable) ||
      path.win32.basename(nodeExecutable).toLowerCase() !== "node.exe") return null;
  return Object.freeze({
    isolation: "os-sandbox",
    profiles: Object.freeze(["node-test", "node-check"]),
    async checkAvailability() {
      return { available: true, reason: "Windows Sandbox executable and Node runtime are present." };
    },
    async run(request) {
      validateRequest(request, nodeExecutable);
      if (request.signal?.aborted) return { cancelled: true };
      const suppliedWorkspaceStat = await fs.lstat(request.filesystemScope);
      if (!suppliedWorkspaceStat.isDirectory() || suppliedWorkspaceStat.isSymbolicLink()) {
        throw new TypeError("The sandbox workspace must not be a symbolic link.");
      }
      const workspaceRoot = await fs.realpath(request.filesystemScope);
      const workspaceStat = await fs.lstat(workspaceRoot);
      if (!workspaceStat.isDirectory() || workspaceStat.isSymbolicLink()) {
        throw new TypeError("The sandbox workspace must be a real directory.");
      }
      const suppliedNodeStat = await fs.lstat(nodeExecutable);
      if (!isRegularFile(suppliedNodeStat)) throw new TypeError("The Node runtime must not be a symbolic link.");
      const nodeRealPath = await fs.realpath(nodeExecutable);
      const nodeStat = await fs.lstat(nodeRealPath);
      if (!isRegularFile(nodeStat)) throw new TypeError("The Node runtime must be a regular file.");

      const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-windows-sandbox-"));
      const nodeRoot = path.join(temporaryRoot, "node");
      const runnerRoot = path.join(temporaryRoot, "runner");
      const outputRoot = path.join(temporaryRoot, "output");
      const configurationPath = path.join(temporaryRoot, "verification.wsb");
      try {
        await Promise.all([
          fs.mkdir(nodeRoot, { mode: 0o700 }),
          fs.mkdir(runnerRoot, { mode: 0o700 }),
          fs.mkdir(outputRoot, { mode: 0o700 })
        ]);
        await fs.mkdir(path.join(outputRoot, "tmp"), { mode: 0o700 });
        const runtimeDirectory = path.dirname(nodeRealPath);
        for (const entry of await fs.readdir(runtimeDirectory, { withFileTypes: true })) {
          if (!entry.isFile() || entry.isSymbolicLink() ||
              !(entry.name.toLowerCase() === "node.exe" || /\.(?:dll|dat)$/i.test(entry.name))) continue;
          const source = path.join(runtimeDirectory, entry.name);
          const stat = await fs.lstat(source);
          if (isRegularFile(stat)) await fs.copyFile(source, path.join(nodeRoot, entry.name));
        }
        if (!exists(path.join(nodeRoot, "node.exe"))) throw new Error("The isolated Node runtime could not be prepared.");

        const guestRequest = {
          args: request.args, cwd: SANDBOX_WORKSPACE,
          timeoutMs: request.timeoutMs, maxOutputBytes: request.maxOutputBytes,
          resultPath: SANDBOX_OUTPUT + "\\result.json"
        };
        await Promise.all([
          fs.writeFile(path.join(runnerRoot, "request.json"), JSON.stringify(guestRequest), { mode: 0o400 }),
          fs.writeFile(path.join(runnerRoot, "runner.mjs"), GUEST_RUNNER, { mode: 0o400 }),
          fs.writeFile(path.join(runnerRoot, "run.ps1"), GUEST_SCRIPT, { mode: 0o400 })
        ]);
        const configuration = buildWindowsSandboxConfiguration({
          workspaceHostPath: workspaceRoot, nodeHostPath: nodeRoot,
          runnerHostPath: runnerRoot, outputHostPath: outputRoot
        });
        await fs.writeFile(configurationPath, configuration, { mode: 0o600 });

        let child, finished = false, cancelled = false, timedOut = false, outputExceeded = false;
        const exitPromise = new Promise((resolve, reject) => {
          child = spawnProcess(sandboxExecutable, [configurationPath], {
            stdio: "ignore", windowsHide: true
          });
          child.once("error", reject);
          child.once("close", (code, signal) => {
            finished = true;
            resolve({ code, signal });
          });
        });
        const terminate = () => { try { child?.kill(); } catch { /* VM may already be closed */ } };
        const abortHandler = () => { cancelled = true; terminate(); };
        request.signal?.addEventListener("abort", abortHandler, { once: true });
        if (request.signal?.aborted) abortHandler();
        const timeout = setTimeout(() => { timedOut = true; terminate(); }, request.timeoutMs + 60_000);
        let monitorBusy = false;
        let monitorPending = Promise.resolve();
        const monitor = setInterval(() => {
          if (finished || outputExceeded || monitorBusy) return;
          monitorBusy = true;
          monitorPending = (async () => {
            try {
              if (await directoryBytes(outputRoot) > MAX_OUTPUT_DIRECTORY_BYTES) {
                outputExceeded = true;
                terminate();
              }
            } catch {
              outputExceeded = true;
              terminate();
            } finally {
              monitorBusy = false;
            }
          })();
        }, 100);
        monitor.unref?.();
        try { await exitPromise; }
        finally {
          clearTimeout(timeout);
          clearInterval(monitor);
          await monitorPending;
          request.signal?.removeEventListener("abort", abortHandler);
        }
        if (cancelled || request.signal?.aborted) return { cancelled: true };
        if (timedOut) return {
          exitCode: 124, timedOut: true, stdout: "",
          stderr: "Windows Sandbox exceeded its verification time limit."
        };
        if (outputExceeded) return {
          exitCode: 1, timedOut: false, stdout: "",
          stderr: "Windows Sandbox output storage limit exceeded."
        };
        try {
          if (await directoryBytes(outputRoot) > MAX_OUTPUT_DIRECTORY_BYTES) {
            return {
              exitCode: 1, timedOut: false, stdout: "",
              stderr: "Windows Sandbox output storage limit exceeded."
            };
          }
        } catch {
          return {
            exitCode: 1, timedOut: false, stdout: "",
            stderr: "Windows Sandbox output storage could not be verified."
          };
        }
        const resultURL = path.join(outputRoot, "result.json");
        let result;
        try {
          const stat = await fs.lstat(resultURL);
          if (!isRegularFile(stat) || stat.size > MAX_OUTPUT_BYTES * 12) throw new Error("Invalid result file.");
          result = JSON.parse(await fs.readFile(resultURL, "utf8"));
        } catch {
          return {
            exitCode: 1, timedOut: false, stdout: "",
            stderr: "Windows Sandbox exited without a valid verification result."
          };
        }
        if (!Number.isInteger(result.exitCode) || typeof result.timedOut !== "boolean" ||
            typeof result.stdout !== "string" || typeof result.stderr !== "string") {
          return {
            exitCode: 1, timedOut: false, stdout: "",
            stderr: "Windows Sandbox returned an invalid verification result."
          };
        }
        return result;
      } finally {
        await fs.rm(temporaryRoot, { recursive: true, force: true }).catch(() => {});
      }
    }
  });
}
