import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import os from "node:os";
import path from "node:path";
import { createFreedomDesktopRuntime } from "./freedom-runtime.js";

async function withRuntime(options, run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "freedom-desktop-"));
  const runtime = createFreedomDesktopRuntime({
    memoryDirectory: directory,
    ...options
  });
  const address = await runtime.start();
  try {
    await run({ runtime, base: `http://127.0.0.1:${address.port}` });
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
}

function auth(runtime) {
  return { authorization: `Bearer ${runtime.token}`, "content-type": "application/json" };
}

test("desktop composition exposes registered capabilities without granting them", async () => {
  await withRuntime({}, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/capabilities", {
      headers: auth(runtime)
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.capabilities.length, 3);
    assert.deepEqual(data.capabilities.map(item => item.id).sort(), [
      "agent.task.run", "memory.notes.read", "memory.notes.write"
    ]);
    assert.equal(data.capabilities.every(item => item.available === false), true);
    assert.equal(data.capabilities.every(item => item.missingPermissions.length === 1), true);
  });
});


test("agent task planning requires its dedicated permission and a local model runtime", async () => {
  await withRuntime({}, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const agent = (await response.json()).capabilities.find(item => item.id === "agent.task.run");
    assert.ok(agent);
    assert.equal(agent.available, false);
    assert.deepEqual(agent.missingPermissions, ["agent.tasks.run"]);
  });

  await withRuntime({ grantedPermissions: ["agent.tasks.run"] }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const agent = (await response.json()).capabilities.find(item => item.id === "agent.task.run");
    assert.ok(agent);
    assert.equal(agent.available, false);
    assert.deepEqual(agent.missingPermissions, []);
    assert.match(agent.reason, /model|adapter/i);
  });
});

test("project inspection is registered only for an explicitly selected root and requires its permission", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(path.join(project, "tests"));
  await writeFile(path.join(project, "tests", "sample.test.js"), "test('sample', () => {});");
  await writeFile(path.join(project, "package.json"), JSON.stringify({
    scripts: { test: "node --test" }
  }));

  await withRuntime({ projectDirectory: project }, async ({ runtime, base }) => {
    const list = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const capabilities = (await list.json()).capabilities;
    const inspector = capabilities.find(item => item.id === "development.project.inspect");
    assert.ok(inspector);
    assert.equal(inspector.available, false);
    assert.deepEqual(inspector.missingPermissions, ["development.inspect"]);

    const denied = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({ plan: [{
        id: "inspect",
        capabilityId: "development.project.inspect",
        task: "development.inspect",
        input: {}
      }] })
    });
    assert.equal((await denied.json()).status, "failed");
  });

  await withRuntime({
    projectDirectory: project,
    grantedPermissions: ["development.inspect"]
  }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({ plan: [{
        id: "inspect",
        capabilityId: "development.project.inspect",
        task: "development.inspect",
        input: {}
      }] })
    });
    const result = await response.json();
    assert.equal(result.status, "completed");
    assert.equal(result.steps[0].output.summary.testFileCount, 1);
    assert.deepEqual(result.steps[0].output.packageScripts, { test: "node --test" });
    assert.equal(JSON.stringify(result).includes("test('sample'"), false);
  });
});


test("patch workspace capability is permission-gated and never edits the selected project", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-patch-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await writeFile(path.join(project, "engine.js"), "export const value = 1;\n");

  await withRuntime({ projectDirectory: project }, async ({ runtime, base }) => {
    const list = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const items = (await list.json()).capabilities;
    const capability = items.find(item => item.id === "development.patch.workspace");
    assert.ok(capability);
    assert.equal(capability.available, false);
    assert.deepEqual(capability.missingPermissions, ["development.patch"]);
  });

  await withRuntime({
    projectDirectory: project,
    grantedPermissions: ["development.patch"]
  }, async ({ runtime, base }) => {
    async function task(operation, extra = {}) {
      const response = await fetch(base + "/v1/tasks", {
        method: "POST",
        headers: auth(runtime),
        body: JSON.stringify({ plan: [{
          id: "workspace",
          capabilityId: "development.patch.workspace",
          task: "development.workspace." + operation,
          input: { operation, ...extra }
        }] })
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    const created = await task("create");
    assert.equal(created.status, "completed");
    const id = created.steps[0].output.workspaceId;
    assert.equal(typeof id, "string");

    const write = await task("write", {
      workspaceId: id,
      path: "engine.js",
      content: "export const value = 2;\n"
    });
    assert.equal(write.status, "completed");

    const read = await task("read", { workspaceId: id, path: "engine.js" });
    assert.equal(read.steps[0].output.content, "export const value = 2;\n");
    assert.equal(await (await import("node:fs/promises")).readFile(
      path.join(project, "engine.js"), "utf8"
    ), "export const value = 1;\n");

    const changes = await task("changes", { workspaceId: id });
    assert.equal(changes.steps[0].output.changes.length, 1);

    const closed = await task("close", { workspaceId: id });
    assert.equal(closed.steps[0].output.closed, true);
    const afterClose = await task("read", { workspaceId: id, path: "engine.js" });
    assert.equal(afterClose.status, "failed");
  });
});

test("memory task API enforces server-side permissions and persists JSON notes", async () => {
  await withRuntime({
    grantedPermissions: ["memory.notes.read", "memory.notes.write"]
  }, async ({ runtime, base }) => {
    const write = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({
        plan: [{
          id: "save-note",
          capabilityId: "memory.notes.write",
          task: "memory.write",
          input: { key: "project-goal", value: { goal: "local-first", count: 3 } }
        }]
      })
    });
    assert.equal(write.status, 200);
    const writeResult = await write.json();
    assert.equal(writeResult.status, "completed");
    assert.equal(writeResult.steps[0].output.saved, true);

    const read = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({
        plan: [{
          id: "read-note",
          capabilityId: "memory.notes.read",
          task: "memory.read",
          input: { key: "project-goal" }
        }]
      })
    });
    assert.equal(read.status, 200);
    const readResult = await read.json();
    assert.equal(readResult.status, "completed");
    assert.deepEqual(readResult.steps[0].output.value, {
      goal: "local-first", count: 3
    });
  });
});

test("client cannot self-grant permissions or invoke unregistered capabilities", async () => {
  await withRuntime({}, async ({ runtime, base }) => {
    const selfGrant = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({
        grantedPermissions: ["memory.notes.write"],
        plan: [{
          id: "save",
          capabilityId: "memory.notes.write",
          task: "memory.write",
          input: { key: "test", value: "no" }
        }]
      })
    });
    assert.equal(selfGrant.status, 400);

    const denied = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({
        plan: [{
          id: "save",
          capabilityId: "memory.notes.write",
          task: "memory.write",
          input: { key: "test", value: "no" }
        }]
      })
    });
    assert.equal(denied.status, 200);
    const result = await denied.json();
    assert.equal(result.status, "failed");
    assert.match(result.steps[0].error, /permissions have not been granted/i);

    const unknown = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({
        plan: [{
          id: "shell",
          capabilityId: "system.shell",
          task: "command.execute",
          input: { command: "whoami" }
        }]
      })
    });
    assert.equal(unknown.status, 200);
    assert.equal((await unknown.json()).status, "failed");
  });
});

test("memory capability rejects malformed identifiers and unsupported tasks", async () => {
  await withRuntime({
    grantedPermissions: ["memory.notes.read", "memory.notes.write"]
  }, async ({ runtime, base }) => {
    const badKey = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({
        plan: [{
          id: "read",
          capabilityId: "memory.notes.read",
          task: "memory.read",
          input: { key: "../secrets" }
        }]
      })
    });
    assert.equal(badKey.status, 200);
    assert.equal((await badKey.json()).status, "failed");

    const tooManySteps = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({ plan: Array.from({ length: 9 }, (_, i) => ({
        id: `step-${i}`,
        capabilityId: "memory.notes.read",
        task: "memory.read",
        input: { key: "note" }
      })) })
    });
    assert.equal(tooManySteps.status, 400);
  });
});

test("composed desktop runtime exposes explicit pairing with scoped, revocable devices", async () => {
  await withRuntime({}, async ({ runtime }) => {
    const session = runtime.pairing.createSession();
    const request = runtime.pairing.requestPairing({
      sessionId: session.sessionId,
      code: session.code,
      deviceName: "Test iPhone",
      deliverySecret: "d".repeat(43)
    });
    const paired = runtime.pairing.approveRequest({
      requestId: request.requestId,
      approved: true,
      scopes: ["chat.use"]
    });
    assert.equal(runtime.pairing.authenticate(paired.token, "chat.use").id, paired.device.id);
    assert.equal(runtime.pairing.authenticate(paired.token, "memory.notes.read"), null);
    assert.equal(runtime.pairing.revoke(paired.device.id), true);
    assert.equal(runtime.pairing.authenticate(paired.token), null);
  });
});

test("paired device credentials and revocations survive desktop runtime restarts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "freedom-pairing-"));
  try {
    const first = createFreedomDesktopRuntime({ memoryDirectory: directory });
    const session = first.pairing.createSession();
    const request = first.pairing.requestPairing({
      sessionId: session.sessionId,
      code: session.code,
      deviceName: "Persistent iPhone",
      deliverySecret: "p".repeat(43)
    });
    const paired = first.pairing.approveRequest({
      requestId: request.requestId,
      approved: true,
      scopes: ["chat.use", "models.list"]
    });
    const storeText = await (await import("node:fs/promises")).readFile(
      path.join(directory, "paired-devices.json"), "utf8"
    );
    assert.equal(storeText.includes(paired.token), false);

    const restarted = createFreedomDesktopRuntime({ memoryDirectory: directory });
    assert.equal(restarted.pairing.authenticate(paired.token, "chat.use").id, paired.device.id);
    assert.equal(restarted.pairing.revoke(paired.device.id), true);

    const afterRevocation = createFreedomDesktopRuntime({ memoryDirectory: directory });
    assert.equal(afterRevocation.pairing.authenticate(paired.token), null);
    assert.equal(afterRevocation.pairing.listDevices()[0].revokedAt !== null, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("desktop runtime exposes an append-only structured development learning record", async () => {
  await withRuntime({}, async ({ runtime }) => {
    const record = await runtime.learning.append({
      taskCategory: "testing",
      patchSha256: "c".repeat(64),
      changedFiles: 1,
      testsPassed: 4,
      testsFailed: 0,
      baselineScore: 0.5,
      candidateScore: 0.75,
      outcome: "accepted_for_review",
      reasonCode: "success"
    });
    assert.equal(record.outcome, "accepted_for_review");
    assert.equal(record.applyAuthorized, undefined);
    assert.equal((await runtime.learning.list()).length, 1);
  });
});


test("workspace verification is permission-gated and refuses to execute without an OS sandbox", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-verify-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(path.join(project, "tests"));
  await writeFile(path.join(project, "tests", "sample.test.js"), "test('sample', () => {});\n");

  await withRuntime({
    projectDirectory: project,
    grantedPermissions: ["development.patch", "development.verify"]
  }, async ({ runtime, base }) => {
    const capabilities = (await (await fetch(base + "/v1/capabilities", {
      headers: auth(runtime)
    })).json()).capabilities;
    const verifier = capabilities.find(item => item.id === "development.workspace.verify");
    assert.ok(verifier);
    assert.equal(verifier.available, false);
    assert.match(verifier.reason, /sandbox adapter is not configured/i);
  });
});

test("workspace verification reports a configured but unavailable local sandbox", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-verify-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await withRuntime({
    projectDirectory: project,
    grantedPermissions: ["development.patch", "development.verify"],
    sandbox: {
      isolation: "container",
      async run() { return { exitCode: 0, timedOut: false, stdout: "", stderr: "" }; },
      async checkAvailability() {
        return { available: false, reason: "Pinned image is missing locally." };
      }
    }
  }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const capability = (await response.json()).capabilities.find(
      item => item.id === "development.workspace.verify"
    );
    assert.equal(capability.available, false);
    assert.match(capability.reason, /Pinned image is missing locally/);
  });
});

test("workspace verification invokes only the fixed command through the injected sandbox", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-verify-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(path.join(project, "tests"));
  await writeFile(path.join(project, "tests", "sample.test.js"), "test('sample', () => {});\n");
  let captured;

  await withRuntime({
    projectDirectory: project,
    grantedPermissions: ["development.patch", "development.verify"],
    sandbox: {
      isolation: "os-sandbox",
      async run(request) {
        captured = request;
        return { exitCode: 0, timedOut: false, stdout: "1 test passed", stderr: "" };
      }
    }
  }, async ({ runtime, base }) => {
    async function task(taskName, input) {
      const response = await fetch(base + "/v1/tasks", {
        method: "POST",
        headers: auth(runtime),
        body: JSON.stringify({ plan: [{
          id: "workspace",
          capabilityId: taskName === "create" ? "development.patch.workspace" : "development.workspace.verify",
          task: taskName === "create" ? "development.workspace.create" : "development.workspace.verify",
          input
        }] })
      });
      return response.json();
    }
    const created = await task("create", { operation: "create" });
    assert.equal(created.status, "completed");
    const workspaceId = created.steps[0].output.workspaceId;
    const verified = await task("verify", {
      workspaceId,
      profile: "node-test",
      files: ["tests/sample.test.js"]
    });
    assert.equal(verified.status, "completed");
    assert.equal(verified.steps[0].output.status, "passed");
    assert.deepEqual(captured.args, ["--test", "tests/sample.test.js"]);
    assert.equal(captured.networkAccess, false);
    assert.deepEqual(captured.environment, {});
    assert.deepEqual(captured.readOnlyPaths, [captured.cwd]);
    assert.deepEqual(captured.writablePaths, []);
  });
});


test("development cycle is permission-gated, sandbox-required, and proposal-only", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-cycle-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await writeFile(path.join(project, "engine.js"), "export const value = 1;\n");

  const stages = {
    async inspect() {
      return { ok: true, evidence: "A reproducible local benchmark shows the tokenizer path is slower than baseline." };
    },
    async diagnose() {
      return { ok: true, objective: "Improve tokenizer path performance", rationale: "Reduce repeated normalization work." };
    },
    async propose() {
      return {
        ok: true,
        proposal: {
          objective: "Improve tokenizer path performance",
          taskCategory: "performance",
          patchSha256: "c".repeat(64),
          changedFiles: [{ path: "ios/Sources/FreedomCore/Tokenizer.swift", additions: 8, deletions: 3 }],
          reviewChanges: [{
            path: "ios/Sources/FreedomCore/Tokenizer.swift",
            before: "let oldValue = 1\\n",
            after: "let newValue = 2\\n"
          }]
        }
      };
    },
    async verify(context) {
      assert.equal(context.sandbox.isolation, "os-sandbox");
      return { ok: true, tests: [{ name: "tokenizer regression suite", status: "passed" }] };
    },
    async measure() {
      return { ok: true, metrics: { kind: "benchmark", baseline: 0.7, candidate: 0.8 } };
    }
  };
  const sandbox = { isolation: "os-sandbox", async run() {
    return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
  } };

  await withRuntime({
    projectDirectory: project,
    developmentStages: stages,
    sandbox
  }, async ({ runtime, base }) => {
    const list = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const capability = (await list.json()).capabilities.find(item =>
      item.id === "development.improvement.cycle"
    );
    assert.ok(capability);
    assert.equal(capability.available, false);
    assert.deepEqual(capability.missingPermissions, ["development.cycle"]);
  });

  await withRuntime({
    projectDirectory: project,
    developmentStages: stages,
    sandbox,
    grantedPermissions: ["development.cycle"]
  }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({ plan: [{
        id: "cycle",
        capabilityId: "development.improvement.cycle",
        task: "development.cycle.run",
        input: { task: "Improve tokenizer path performance" }
      }] })
    });
    const result = await response.json();
    assert.equal(result.status, "completed");
    assert.equal(result.steps[0].output.status, "reviewable");
    assert.equal(result.steps[0].output.applyAuthorized, false);
    assert.equal(result.steps[0].output.proposal.changedFiles.length, 1);
    assert.equal(result.steps[0].output.proposal.reviewChanges[0].before, "let oldValue = 1\\n");
    assert.equal(result.steps[0].output.proposal.reviewChanges[0].after, "let newValue = 2\\n");
    assert.equal(result.steps[0].output.learningRecord.hash.length, 64);
    const records = await runtime.learning.list();
    assert.equal(records.length, 1);
    assert.equal(records[0].taskCategory, "performance");
    assert.equal(records[0].patchSha256, "c".repeat(64));
    assert.equal(records[0].outcome, "accepted_for_review");
    assert.equal(Object.hasOwn(records[0], "prompt"), false);
  });
});

test("records failed verification outcomes without storing task text", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-cycle-failure-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await writeFile(path.join(project, "engine.js"), "export const value = 1;\\n");
  const stages = {
    async inspect() {
      return { ok: true, evidence: "A repeatable regression is reproduced in the local test suite." };
    },
    async diagnose() {
      return { ok: true, objective: "Improve regression reliability", rationale: "Isolate the failure." };
    },
    async propose() {
      return { ok: true, proposal: {
        objective: "Improve regression reliability",
        taskCategory: "testing",
        patchSha256: "d".repeat(64),
        changedFiles: [{ path: "engine.js", additions: 1, deletions: 1 }]
      }};
    },
    async verify() { return { ok: false, reason: "A regression test failed." }; },
    async measure() { throw new Error("Measure must not run after a failed verification."); }
  };
  const sandbox = { isolation: "os-sandbox", async run() {
    return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
  } };
  await withRuntime({
    projectDirectory: project,
    developmentStages: stages,
    sandbox,
    grantedPermissions: ["development.cycle"]
  }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime),
      body: JSON.stringify({ plan: [{
        id: "failed-cycle",
        capabilityId: "development.improvement.cycle",
        task: "development.cycle.run",
        input: { task: "Improve regression reliability", taskCategory: "testing" }
      }] })
    });
    const result = await response.json();
    assert.equal(result.steps[0].output.status, "blocked");
    assert.equal(result.steps[0].output.learningRecord.hash.length, 64);
    const records = await runtime.learning.list();
    assert.equal(records.length, 1);
    assert.equal(records[0].taskCategory, "testing");
    assert.equal(records[0].patchSha256, "d".repeat(64));
    assert.equal(records[0].changedFiles, 1);
    assert.equal(records[0].testsPassed, null);
    assert.equal(records[0].testsFailed, null);
    assert.equal(records[0].outcome, "rejected");
    assert.equal(records[0].reasonCode, "test_failure");
    assert.equal(JSON.stringify(records).includes("Improve regression reliability"), false);
  });
});

test("development cycle stays unavailable when its sandbox or trusted stages are missing", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-cycle-project-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await withRuntime({
    projectDirectory: project,
    grantedPermissions: ["development.cycle"],
    developmentStages: {}
  }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const capability = (await response.json()).capabilities.find(item =>
      item.id === "development.improvement.cycle"
    );
    assert.ok(capability);
    assert.equal(capability.available, false);
    assert.match(capability.reason, /five trusted stage adapters and an OS-level sandbox/i);
  });
});

test("client disconnect cancels a running self-improvement stage", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-cycle-cancel-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(path.join(project, "tests"));
  await writeFile(path.join(project, "tests", "sample.test.js"), "test('sample', () => {});");

  let stageSignal;
  let observedAbort = false;
  const developmentStages = {
    async checkAvailability() { return { available: true }; },
    async inspect({ signal }) {
      stageSignal = signal;
      return new Promise((resolve, reject) => {
        const cancel = () => {
          observedAbort = true;
          const error = new Error("cancelled");
          error.name = "AbortError";
          reject(error);
        };
        if (signal.aborted) cancel();
        else signal.addEventListener("abort", cancel, { once: true });
      });
    },
    async diagnose() { throw new Error("Must not reach diagnosis after cancellation."); },
    async propose() { throw new Error("Must not reach proposal after cancellation."); },
    async verify() { throw new Error("Must not reach verification after cancellation."); },
    async measure() { throw new Error("Must not reach measurement after cancellation."); },
    async cleanup() {}
  };
  await withRuntime({
    projectDirectory: project,
    developmentStages,
    sandbox: { isolation: "os-sandbox", async run() {
      return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
    } },
    grantedPermissions: ["development.cycle"]
  }, async ({ runtime, base }) => {
    const clientRequest = httpRequest(base + "/v1/tasks", {
      method: "POST",
      headers: auth(runtime)
    });
    const responsePromise = new Promise((resolve, reject) => {
      clientRequest.once("response", resolve);
      clientRequest.once("error", reject);
    });
    clientRequest.end(JSON.stringify({ plan: [{
      id: "cycle",
      capabilityId: "development.improvement.cycle",
      task: "development.cycle.run",
      input: { task: "Improve the reliability of the project runtime" }
    }] }));
    const deadline = Date.now() + 3000;
    while (!stageSignal && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(stageSignal, "development stage did not receive a cancellation signal");
    clientRequest.destroy();
    await assert.rejects(responsePromise);
    const abortDeadline = Date.now() + 3000;
    while (!observedAbort && Date.now() < abortDeadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(observedAbort, true);
  });
});

test("first-party development capabilities remain available in strict independence mode", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-independent-cycle-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const developmentStages = {
    async checkAvailability() { return { available: true }; },
    async inspect() { return { ok: true }; },
    async diagnose() { return { ok: true }; },
    async propose() { return { ok: true }; },
    async verify() { return { ok: true }; },
    async measure() { return { ok: true }; },
    async cleanup() {}
  };
  const sandbox = {
    isolation: "os-sandbox",
    async checkAvailability() { return { available: true }; },
    async run() { return { exitCode: 0, timedOut: false, stdout: "", stderr: "" }; }
  };
  await withRuntime({
    projectDirectory: project,
    developmentStages,
    sandbox,
    independenceMode: true,
    grantedPermissions: ["development.cycle"]
  }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const data = await response.json();
    const capability = data.capabilities.find(item => item.id === "development.improvement.cycle");
    assert.ok(capability);
    assert.equal(capability.owner, "project-freedom");
    assert.equal(capability.execution, "local");
    assert.equal(capability.available, true);
  });
});


test("the first-party local model enables autonomous development in independence mode", async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), "freedom-owned-development-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const ownedModelAdapter = {
    id: "freedom.test-autonomous-model",
    provider: "Project Freedom test model",
    owner: "project-freedom",
    execution: "local",
    tasks: ["text.generate"],
    async checkAvailability() { return { available: true }; },
    async generate() { return { text: "{}" }; }
  };
  const sandbox = {
    isolation: "os-sandbox",
    async checkAvailability() { return { available: true }; },
    async run() { return { exitCode: 0, timedOut: false, stdout: "", stderr: "" }; }
  };
  await withRuntime({
    projectDirectory: project,
    ownedModelAdapter,
    sandbox,
    independenceMode: true,
    grantedPermissions: ["development.cycle"]
  }, async ({ runtime, base }) => {
    const response = await fetch(base + "/v1/capabilities", { headers: auth(runtime) });
    const data = await response.json();
    const capability = data.capabilities.find(item => item.id === "development.improvement.cycle");
    assert.ok(capability);
    assert.equal(capability.available, true);
    assert.equal(capability.owner, "project-freedom");
    assert.equal(capability.execution, "local");
  });
});

test("registers the first-party local model adapter before optional user-hosted models and disposes it on close", async () => {
  let disposed = false;
  const ownedModelAdapter = {
    id: "freedom.test-local",
    provider: "Project Freedom test model",
    owner: "project-freedom",
    execution: "local",
    tasks: ["text.generate"],
    async checkAvailability() { return { available: true }; },
    async generate() { return { text: "local result" }; },
    async dispose() { disposed = true; }
  };
  await withRuntime({
    ownedModelAdapter,
    model: "optional-loopback-model",
    independenceMode: true
  }, async ({ runtime }) => {
    const models = runtime.models.list();
    assert.equal(models[0].id, "freedom.test-local");
    const selected = await runtime.models.resolve({
      task: "text.generate",
      independenceMode: true
    });
    assert.equal(selected.available, true);
    assert.equal(selected.adapter.id, "freedom.test-local");
    assert.equal(selected.execution, "local");
  });
  assert.equal(disposed, true);
});
