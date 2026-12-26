import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createIsolatedPatchWorkspace } from "./patch-workspace.js";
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

test("runs only the fixed Swift package test profile from the isolated workspace", async () => {
  const swiftWorkspace = {
    ...workspace,
    async readFile(relative) {
      assert.equal(relative, "ios/Package.swift");
      return "// Swift package manifest";
    }
  };
  let captured;
  const result = await runWorkspaceVerification({
    workspace: swiftWorkspace,
    sandbox: {
      isolation: "container",
      async checkAvailability({ profile }) {
        assert.equal(profile, "swift-test");
        return { available: true };
      },
      async run(request) {
        captured = request;
        return { exitCode: 0, timedOut: false, stdout: "Swift tests passed", stderr: "" };
      }
    },
    profile: "swift-test"
  });
  assert.equal(result.status, "passed");
  assert.equal(captured.executable, "swift");
  assert.deepEqual(captured.args, [
    "test", "--package-path", "ios",
    "--disable-automatic-resolution", "--scratch-path", "/build"
  ]);
  assert.equal(captured.networkAccess, false);
  assert.deepEqual(captured.environment, {});
  assert.deepEqual(captured.readOnlyPaths, [workspace.root]);
  assert.deepEqual(captured.writablePaths, []);
});

test("Swift verification refuses a missing package manifest", async () => {
  await assert.rejects(() => runWorkspaceVerification({
    workspace: { ...workspace, async readFile() { throw new Error("missing"); } },
    sandbox: { isolation: "container", async run() { throw new Error("must not run"); } },
    profile: "swift-test"
  }), /ios\/Package.swift/);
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

test("accepts ordinary uppercase filenames and rejects control characters", async () => {
  let captured;
  const sandbox = { isolation: "container", async run(request) {
    captured = request;
    return { exitCode: 0, timedOut: false, stdout: "ok", stderr: "" };
  } };
  const result = await runWorkspaceVerification({
    workspace, sandbox, files: ["tests/Node.test.js"]
  });
  assert.equal(result.ok, true);
  assert.deepEqual(captured.args, ["--test", "tests/Node.test.js"]);
  await assert.rejects(() => runWorkspaceVerification({
    workspace, sandbox, files: ["tests/bad\\u0001.test.js"]
  }), /safe JavaScript test/);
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

test("reports unsupported sandbox profiles as unavailable without invoking the adapter", async () => {
  let checked = false;
  let ran = false;
  const result = await runWorkspaceVerification({
    workspace: {
      ...workspace,
      async readFile(relative) {
        assert.equal(relative, "ios/Package.swift");
        return "// Swift package manifest";
      }
    },
    sandbox: {
      isolation: "os-sandbox",
      profiles: ["node-test", "node-check"],
      async checkAvailability() { checked = true; return { available: true }; },
      async run() { ran = true; throw new Error("must not run"); }
    },
    profile: "swift-test"
  });
  assert.equal(result.status, "unavailable");
  assert.equal(checked, false);
  assert.equal(ran, false);
});

test("fixed Swift verification can read the real isolated manifest without making it editable", async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-swift-workspace-"));
  t.after(() => fs.rm(project, { recursive: true, force: true }));
  await fs.mkdir(path.join(project, "ios"), { recursive: true });
  const manifest = "// swift-tools-version: 6.1\nimport PackageDescription\nlet package = Package(name: \"FreedomCore\")\n";
  await fs.writeFile(path.join(project, "ios", "Package.swift"), manifest);
  const isolated = await createIsolatedPatchWorkspace(project);
  t.after(() => isolated.close());

  let captured;
  const result = await runWorkspaceVerification({
    workspace: isolated,
    sandbox: {
      isolation: "container",
      profiles: ["swift-test"],
      async checkAvailability({ profile }) {
        assert.equal(profile, "swift-test");
        return { available: true };
      },
      async run(request) {
        captured = request;
        return { exitCode: 0, timedOut: false, stdout: "Swift tests passed", stderr: "" };
      }
    },
    profile: "swift-test"
  });
  assert.equal(result.status, "passed");
  assert.equal(captured.executable, "swift");
  assert.deepEqual(captured.args, [
    "test", "--package-path", "ios",
    "--disable-automatic-resolution", "--scratch-path", "/build"
  ]);
  assert.equal(await isolated.readFile("ios/Package.swift"), manifest);
  await assert.rejects(
    () => isolated.writeFile("ios/Package.swift", manifest + "// changed\n"),
    /Unsafe or protected/
  );
});
