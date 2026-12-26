import test from "node:test";
import assert from "node:assert/strict";
import { runWorkspaceVerification } from "./sandboxed-test-runner.js";

const workspace = {
  root: "/tmp/freedom-workspace",
  async listChanges() { return []; },
  async readFile() { return "test"; }
};

test("refuses to run tests without a verified OS sandbox adapter", async () => {
  const result = await runWorkspaceVerification({
    workspace,
    files: ["tests/example.test.js"]
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "unavailable");
  assert.match(result.reason, /OS-level sandbox/);
});

test("uses a fixed Node test command and disables network access", async () => {
  let captured;
  const result = await runWorkspaceVerification({
    workspace,
    sandbox: {
      isolation: "container",
      async run(request) {
        captured = request;
        return { exitCode: 0, timedOut: false, stdout: "ok", stderr: "" };
      }
    },
    files: ["tests/example.test.js"]
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "passed");
  assert.deepEqual(captured.args, ["--test", "tests/example.test.js"]);
  assert.equal(captured.networkAccess, false);
  assert.deepEqual(captured.environment, {});
  assert.deepEqual(captured.readOnlyPaths, [workspace.root]);
  assert.deepEqual(captured.writablePaths, []);
  assert.equal(captured.executable.endsWith("node") || captured.executable.endsWith("node.exe"), true);
});

test("rejects option-like paths before passing arguments to Node", async () => {
  const sandbox = { isolation: "container", async run() {
    throw new Error("must not be called");
  } };
  await assert.rejects(() => runWorkspaceVerification({
    workspace, sandbox, profile: "node-check", files: ["--inspect.js"]
  }), /safe JavaScript/);
});

test("rejects arbitrary commands, traversal paths, and unsafe test paths", async () => {
  const sandbox = { isolation: "container", async run() {
    throw new Error("must not be called");
  } };
  await assert.rejects(() => runWorkspaceVerification({
    workspace, sandbox, profile: "shell", files: ["tests/example.test.js"]
  }), /Unsupported verification profile/);
  for (const unsafePath of [
    "../outside.test.js",
    "C:tests/example.test.js",
    "tests/CON.test.js",
    "tests/trailing .test.js "
  ]) {
    await assert.rejects(() => runWorkspaceVerification({
      workspace, sandbox, files: [unsafePath]
    }), /safe JavaScript test/);
  }
  await assert.rejects(() => runWorkspaceVerification({
    workspace, sandbox, files: ["src/engine.js"]
  }), /safe JavaScript test/);
});

test("bounds output and rejects excessive timeout", async () => {
  const sandbox = { isolation: "os-sandbox", async run() {
    return { exitCode: 0, timedOut: false, stdout: "x".repeat(70_000), stderr: "" };
  } };
  const result = await runWorkspaceVerification({
    workspace, sandbox, files: ["tests/example.test.js"]
  });
  assert.ok(result.stdout.length < 66_000);
  await assert.rejects(() => runWorkspaceVerification({
    workspace, sandbox, files: ["tests/example.test.js"], timeoutMs: 900_000
  }), /between 1 and 300 seconds/);
});

test("reports timeout and cancellation without claiming a pass", async () => {
  const timedOut = await runWorkspaceVerification({
    workspace,
    sandbox: { isolation: "container", async run() {
      return { exitCode: 124, timedOut: true, stdout: "", stderr: "timeout" };
    } },
    files: ["tests/example.test.js"]
  });
  assert.equal(timedOut.status, "timed_out");
  assert.equal(timedOut.ok, false);

  const controller = new AbortController();
  controller.abort();
  const cancelled = await runWorkspaceVerification({
    workspace, sandbox: { isolation: "container", async run() {
      throw new Error("must not run");
    } }, files: ["tests/example.test.js"], signal: controller.signal
  });
  assert.equal(cancelled.status, "cancelled");
});
