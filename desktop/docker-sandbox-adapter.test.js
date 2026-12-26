import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDockerSandboxAdapter } from "./docker-sandbox-adapter.js";
import { runWorkspaceVerification } from "./sandboxed-test-runner.js";

const image = "sha256:" + "a".repeat(64);

async function makeWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-docker-test-"));
  return {
    root,
    async close() { await fs.rm(root, { recursive: true, force: true }); },
    async listChanges() { return []; },
    async readFile() { return "fixture"; }
  };
}

function successfulSpawn({ stdout = "tests passed", stderr = "", exitCode = 0 } = {}) {
  const calls = [];
  const spawnProcess = (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    queueMicrotask(() => {
      let ended = 0;
      const finish = () => {
        ended += 1;
        if (ended === 2) child.emit("close", exitCode, null);
      };
      child.stdout.once("end", finish);
      child.stderr.once("end", finish);
      child.stdout.end(stdout);
      child.stderr.end(stderr);
    });
    return child;
  };
  return { calls, spawnProcess };
}

test("requires an immutable local image ID or digest", () => {
  assert.throws(() => createDockerSandboxAdapter({ image: "node:22-alpine" }), /pinned immutable .* sandbox image ID or repository digest/i);
  assert.throws(() => createDockerSandboxAdapter({ image: "node:22-alpine@latest" }), /pinned immutable .* sandbox image ID or repository digest/i);
  assert.doesNotThrow(() => createDockerSandboxAdapter({ image }));
  assert.doesNotThrow(() => createDockerSandboxAdapter({
    image: "registry.example/freedom/node@sha256:" + "b".repeat(64)
  }));
});

test("accepts only the fixed Swift package test command", async t => {
  const workspace = await makeWorkspace();
  t.after(() => workspace.close());
  const swiftImage = "sha256:" + "c".repeat(64);
  const fake = successfulSpawn();
  const sandbox = createDockerSandboxAdapter({ image, swiftImage, spawnProcess: fake.spawnProcess });
  const result = await sandbox.run({
    executable: "swift",
    args: ["test", "--package-path", "ios", "--disable-automatic-resolution", "--scratch-path", "/build"],
    cwd: workspace.root,
    filesystemScope: workspace.root,
    readOnlyPaths: [workspace.root],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 120_000,
    maxOutputBytes: 64 * 1024
  });
  assert.equal(result.exitCode, 0);
  const call = fake.calls[0];
  assert.ok(call.args.includes("--network=none"));
  assert.ok(call.args.includes(swiftImage));
  assert.ok(call.args.includes("swift"));
  assert.ok(call.args.includes("test"));
  assert.ok(call.args.includes("--package-path"));
  assert.ok(call.args.includes("ios"));
  assert.ok(call.args.includes("--env=PATH=/usr/local/swift/usr/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"));
  assert.ok(call.args.includes("--tmpfs=/build:rw,nosuid,nodev,size=512m,mode=1777"));
  assert.ok(call.args.includes("--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777"));
  assert.ok(call.args.some(value => value.endsWith(",target=/workspace,readonly")));
});

test("requires a separate pinned image for Swift verification", async () => {
  const nodeOnlyFake = successfulSpawn();
  const nodeOnly = createDockerSandboxAdapter({ image, spawnProcess: nodeOnlyFake.spawnProcess });
  assert.deepEqual(nodeOnly.profiles, ["node-test", "node-check"]);
  const unavailable = await nodeOnly.checkAvailability({ profile: "swift-test" });
  assert.equal(unavailable.available, false);
  assert.match(unavailable.reason, /Swift sandbox image is not configured/);
  assert.equal(nodeOnlyFake.calls.length, 0);

  const swiftImage = "sha256:" + "d".repeat(64);
  const swiftFake = successfulSpawn();
  const withSwift = createDockerSandboxAdapter({
    image, swiftImage, spawnProcess: swiftFake.spawnProcess
  });
  assert.deepEqual(withSwift.profiles, ["node-test", "node-check", "swift-test"]);
  assert.deepEqual(
    await withSwift.checkAvailability({ profile: "swift-test" }),
    { available: true }
  );
  assert.deepEqual(swiftFake.calls[0].args, ["image", "inspect", swiftImage]);
});

test("checks only the pinned local image and never pulls it", async () => {
  const availableFake = successfulSpawn({ stdout: "image exists" });
  const available = createDockerSandboxAdapter({ image, spawnProcess: availableFake.spawnProcess });
  assert.deepEqual(await available.checkAvailability(), { available: true });
  assert.deepEqual(availableFake.calls[0].args, ["image", "inspect", image]);

  const missingFake = successfulSpawn({ exitCode: 1, stderr: "not found" });
  const missing = createDockerSandboxAdapter({ image, spawnProcess: missingFake.spawnProcess });
  const status = await missing.checkAvailability();
  assert.equal(status.available, false);
  assert.match(status.reason, /No image will be pulled/);
  assert.deepEqual(missingFake.calls[0].args, ["image", "inspect", image]);
});

test("runs the fixed verification command in a locked-down, networkless container", async t => {
  const workspace = await makeWorkspace();
  t.after(() => workspace.close());
  const fake = successfulSpawn();
  const sandbox = createDockerSandboxAdapter({ image, spawnProcess: fake.spawnProcess });
  const direct = await sandbox.run({
    executable: process.execPath,
    args: ["--test", "tests/engine.test.js"],
    cwd: workspace.root,
    filesystemScope: workspace.root,
    readOnlyPaths: [workspace.root],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 120_000,
    maxOutputBytes: 64 * 1024
  });
  assert.equal(direct.exitCode, 0);
  const result = await runWorkspaceVerification({
    workspace,
    sandbox,
    files: ["tests/engine.test.js"]
  });

  assert.equal(result.status, "passed");
  assert.equal(result.ok, true);
  assert.equal(fake.calls.length, 3);
  const call = fake.calls[0];
  assert.equal(call.executable, "docker");
  assert.equal(call.options.shell, false);
  assert.equal(call.options.stdio[0], "ignore");
  for (const flag of [
    "run", "--rm", "--pull=never", "--network=none", "--read-only",
    "--cap-drop=ALL", "--security-opt=no-new-privileges:true",
    "--pids-limit=128", "--memory=1g", "--memory-swap=1g", "--cpus=1",
    "--stop-timeout=1", "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
    "--workdir=/workspace", "--env=HOME=/tmp", image, "node", "--test",
    "tests/engine.test.js"
  ]) assert.ok(call.args.includes(flag), "missing Docker isolation flag: " + flag);
  assert.ok(call.args.includes("--mount"));

  const canonicalRoot = await fs.realpath(workspace.root);
  assert.ok(call.args.includes("type=bind,source=" + canonicalRoot + ",target=/workspace,readonly"));
  assert.equal(call.args.includes("--privileged"), false);
  assert.equal(call.args.some(value => value.includes("docker.sock")), false);
});

test("rejects network, extra writable paths, arbitrary commands and unsafe paths before spawning", async t => {
  const workspace = await makeWorkspace();
  t.after(() => workspace.close());
  const fake = successfulSpawn();
  const sandbox = createDockerSandboxAdapter({ image, spawnProcess: fake.spawnProcess });
  const base = {
    executable: process.execPath,
    args: ["--test", "tests/engine.test.js"],
    cwd: workspace.root,
    filesystemScope: workspace.root,
    readOnlyPaths: [workspace.root],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024
  };
  await assert.rejects(() => sandbox.run({ ...base, networkAccess: true }), /bounded, workspace-scoped/);
  await assert.rejects(() => sandbox.run({ ...base, writablePaths: [workspace.root] }), /bounded, workspace-scoped/);
  await assert.rejects(() => sandbox.run({ ...base, writablePaths: [workspace.root, os.tmpdir()] }), /bounded, workspace-scoped/);
  await assert.rejects(() => sandbox.run({ ...base, readOnlyPaths: [] }), /bounded, workspace-scoped/);
  await assert.rejects(() => sandbox.run({ ...base, args: ["--eval", "process.exit(0)"] }), /unsupported Node command/);
  await assert.rejects(() => sandbox.run({ ...base, args: ["--test", "../outside.test.js"] }), /unsupported Node command/);
  await assert.rejects(() => sandbox.run({ ...base, args: ["--test", "src/engine.js"] }), /unsupported Node command/);
  await assert.rejects(() => sandbox.run({
    ...base, executable: "swift", args: ["run", "--package-path", "ios"]
  }), /fixed Swift package test command/);
  assert.equal(fake.calls.length, 0);
});

test("reports cancellation from the container process without a pass", async t => {
  const workspace = await makeWorkspace();
  t.after(() => workspace.close());
  const spawnCalls = [];
  const spawnProcess = (executable, args) => {
    spawnCalls.push(args);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    if (args[0] === "rm" || args[0] === "image") {
      queueMicrotask(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0, null);
      });
    }
    child.kill = signal => {
      queueMicrotask(() => child.emit("close", null, signal));
      return true;
    };
    return child;
  };
  const sandbox = createDockerSandboxAdapter({ image, spawnProcess });
  const controller = new AbortController();
  const pending = runWorkspaceVerification({
    workspace,
    sandbox,
    files: ["tests/engine.test.js"],
    signal: controller.signal
  });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  const result = await pending;
  assert.equal(result.status, "cancelled");
  assert.equal(result.ok, false);
  assert.ok(spawnCalls.some(args =>
    args[0] === "rm" && args[1] === "--force" &&
    args[2].startsWith("freedom-verification-")
  ));
});

test("bounds output from the container process", async t => {
  const workspace = await makeWorkspace();
  t.after(() => workspace.close());
  const fake = successfulSpawn({ stdout: "x".repeat(100_000) });
  const sandbox = createDockerSandboxAdapter({ image, spawnProcess: fake.spawnProcess });
  const result = await runWorkspaceVerification({
    workspace,
    sandbox,
    files: ["tests/engine.test.js"]
  });
  assert.ok(result.stdout.length < 66_000);
  assert.match(result.stdout, /container output truncated/);
});

test("bounds combined stdout and stderr to one shared output budget", async t => {
  const workspace = await makeWorkspace();
  t.after(() => workspace.close());
  const fake = successfulSpawn({ stdout: "o".repeat(900), stderr: "e".repeat(900) });
  const sandbox = createDockerSandboxAdapter({ image, spawnProcess: fake.spawnProcess });
  const result = await sandbox.run({
    executable: process.execPath,
    args: ["--check", "src/engine.js"],
    cwd: workspace.root,
    filesystemScope: workspace.root,
    readOnlyPaths: [workspace.root],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 5_000,
    maxOutputBytes: 1024
  });
  assert.ok(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) <= 1024);
  assert.match(result.stdout + result.stderr, /container output truncated/);
});

test("honors a smaller caller-specified output limit", async t => {
  const workspace = await makeWorkspace();
  t.after(() => workspace.close());
  const fake = successfulSpawn({ stdout: "x".repeat(100_000) });
  const sandbox = createDockerSandboxAdapter({ image, spawnProcess: fake.spawnProcess });
  const result = await sandbox.run({
    executable: process.execPath,
    args: ["--check", "src/engine.js"],
    cwd: workspace.root,
    filesystemScope: workspace.root,
    readOnlyPaths: [workspace.root],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 5_000,
    maxOutputBytes: 1024
  });
  assert.ok(Buffer.byteLength(result.stdout) <= 1024);
  assert.match(result.stdout, /container output truncated/);
});

test("rejects symlink workspaces", async t => {
  const workspace = await makeWorkspace();
  const link = path.join(os.tmpdir(), "freedom-docker-link-" + Date.now());
  await fs.symlink(workspace.root, link, "dir");
  t.after(async () => {
    await fs.rm(link, { force: true });
    await workspace.close();
  });
  const fake = successfulSpawn();
  const sandbox = createDockerSandboxAdapter({ image, spawnProcess: fake.spawnProcess });
  await assert.rejects(() => sandbox.run({
    executable: process.execPath,
    args: ["--test", "tests/engine.test.js"],
    cwd: link,
    filesystemScope: link,
    readOnlyPaths: [link],
    writablePaths: [],
    networkAccess: false,
    environment: {},
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024
  }), /real directory/);
  assert.equal(fake.calls.length, 0);
});
