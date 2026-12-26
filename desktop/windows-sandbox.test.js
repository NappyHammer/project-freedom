import test from "node:test";
import assert from "node:assert/strict";
import { buildWindowsSandboxConfiguration, createWindowsSandboxAdapter } from "./windows-sandbox.js";

test("Windows sandbox configuration disables networking and host integrations", () => {
  const configuration = buildWindowsSandboxConfiguration({
    workspaceHostPath: "C:\\Freedom & Work\\workspace",
    nodeHostPath: "C:\\Freedom & Work\\node",
    runnerHostPath: "C:\\Freedom & Work\\runner",
    outputHostPath: "C:\\Freedom & Work\\output"
  });
  assert.match(configuration, /<Networking>Disable<\\/Networking>/);
  assert.match(configuration, /<ClipboardRedirection>Disable<\\/ClipboardRedirection>/);
  assert.match(configuration, /<ProtectedClient>Enable<\\/ProtectedClient>/);
  assert.match(configuration, /<MemoryInMB>2048<\\/MemoryInMB>/);
  assert.match(configuration, /Freedom &amp; Work/);
  assert.equal((configuration.match(/<ReadOnly>true<\\/ReadOnly>/g) || []).length, 3);
  assert.equal((configuration.match(/<ReadOnly>false<\\/ReadOnly>/g) || []).length, 1);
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
