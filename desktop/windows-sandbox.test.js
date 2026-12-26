import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildWindowsSandboxConfiguration, createWindowsSandboxAdapter } from "./windows-sandbox.js";

test("Windows sandbox configuration disables networking and host integrations", () => {
  const configuration = buildWindowsSandboxConfiguration({
    workspaceHostPath: "C:\\Freedom & Work\\workspace",
    nodeHostPath: "C:\\Freedom & Work\\node",
    runnerHostPath: "C:\\Freedom & Work\\runner",
    outputHostPath: "C:\\Freedom & Work\\output"
  });
  assert.match(configuration, /<Networking>Disable<\/Networking>/);
  assert.match(configuration, /<ClipboardRedirection>Disable<\/ClipboardRedirection>/);
  assert.match(configuration, /<ProtectedClient>Enable<\/ProtectedClient>/);
  assert.match(configuration, /<MemoryInMB>2048<\/MemoryInMB>/);
  assert.match(configuration, /Freedom &amp; Work/);
  assert.equal((configuration.match(/<ReadOnly>true<\/ReadOnly>/g) || []).length, 3);
  assert.equal((configuration.match(/<ReadOnly>false<\/ReadOnly>/g) || []).length, 1);
});

test("Windows sandbox adapter is unavailable off Windows or without required executables", () => {
  assert.equal(createWindowsSandboxAdapter({ platform: "linux" }), null);
  assert.equal(createWindowsSandboxAdapter({
    platform: "win32",
    sandboxExecutable: "C:\\Windows\\System32\\WindowsSandbox.exe",
    nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
    exists: () => false
  }), null);
});

test("Windows sandbox rejects arbitrary or writable workspace requests", async () => {
  const adapter = createWindowsSandboxAdapter({
    platform: "win32",
    sandboxExecutable: "C:\\Windows\\System32\\WindowsSandbox.exe",
    nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
    exists: () => true
  });
  assert.ok(adapter);
  await assert.rejects(() => adapter.run({
    executable: "C:\\Program Files\\nodejs\\node.exe",
    args: ["--eval", "process.exit(0)"],
    cwd: "C:\\workspace",
    filesystemScope: "C:\\workspace",
    readOnlyPaths: ["C:\\workspace"],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 30_000,
    maxOutputBytes: 64 * 1024
  }), /fixed Node test and syntax-check profiles/);
  await assert.rejects(() => adapter.run({
    executable: "C:\\Program Files\\nodejs\\node.exe",
    args: ["--test", "tests/example.test.js"],
    cwd: "C:\\workspace",
    filesystemScope: "C:\\workspace",
    readOnlyPaths: ["C:\\workspace"],
    writablePaths: ["C:\\workspace"],
    networkAccess: false,
    environment: {},
    timeoutMs: 30_000,
    maxOutputBytes: 64 * 1024
  }), /read-only workspace verification request/);
});

test("runs the fixed verification profile through the Windows Sandbox adapter contract", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-wsb-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace");
  const runtime = path.join(root, "runtime");
  await Promise.all([fs.mkdir(workspace), fs.mkdir(runtime)]);
  await fs.mkdir(path.join(workspace, "tests"));
  await fs.writeFile(path.join(workspace, "tests", "example.test.js"), "test('example', () => {});");
  const nodeExecutable = path.join(runtime, "node.exe");
  const sandboxExecutable = path.join(root, "WindowsSandbox.exe");
  await fs.writeFile(nodeExecutable, "test runtime placeholder");
  await fs.writeFile(sandboxExecutable, "sandbox executable placeholder");
  let configuration = "";

  const adapter = createWindowsSandboxAdapter({
    platform: "win32",
    sandboxExecutable,
    nodeExecutable,
    exists: existsSync,
    spawnProcess: (_executable, args) => {
      const child = new EventEmitter();
      child.kill = () => {};
      queueMicrotask(async () => {
        configuration = await fs.readFile(args[0], "utf8");
        const mappings = [...configuration.matchAll(/<HostFolder>(.*?)<\/HostFolder>/g)];
        const outputRoot = mappings[3][1].replace(/&amp;/g, "&").replace(/&quot;/g, "\"")
          .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
        await fs.writeFile(path.join(outputRoot, "result.json"), JSON.stringify({
          exitCode: 0, timedOut: false, stdout: "sandbox pass", stderr: ""
        }));
        child.emit("close", 0, null);
      });
      return child;
    }
  });

  const result = await adapter.run({
    executable: nodeExecutable,
    args: ["--test", "tests/example.test.js"],
    cwd: workspace,
    filesystemScope: workspace,
    readOnlyPaths: [workspace],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 10_000,
    maxOutputBytes: 64 * 1024
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.stdout, "sandbox pass");
  assert.match(configuration, /<Networking>Disable<\/Networking>/);

  const excessiveAdapter = createWindowsSandboxAdapter({
    platform: "win32",
    sandboxExecutable,
    nodeExecutable,
    exists: existsSync,
    spawnProcess: (_executable, args) => {
      const child = new EventEmitter();
      child.kill = () => {};
      queueMicrotask(async () => {
        const config = await fs.readFile(args[0], "utf8");
        const mappings = [...config.matchAll(/<HostFolder>(.*?)<\/HostFolder>/g)];
        const outputRoot = mappings[3][1];
        let nested = outputRoot;
        for (let index = 0; index < 18; index += 1) {
          nested = path.join(nested, "d" + index);
          await fs.mkdir(nested);
        }
        child.emit("close", 0, null);
      });
      return child;
    }
  });
  const excessive = await excessiveAdapter.run({
    executable: nodeExecutable,
    args: ["--test", "tests/example.test.js"],
    cwd: workspace,
    filesystemScope: workspace,
    readOnlyPaths: [workspace],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 10_000,
    maxOutputBytes: 64 * 1024
  });
  assert.equal(excessive.exitCode, 1);
  assert.match(excessive.stderr, /output storage limit exceeded/);
});
