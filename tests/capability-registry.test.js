import test from "node:test";
import assert from "node:assert/strict";
import { CapabilityRegistry } from "../core/capability-registry.js";

function capability(overrides = {}) {
  return {
    id: "documents.read",
    version: "1.0.0",
    execution: "local",
    tasks: ["document.read"],
    permissions: [],
    async checkAvailability() { return { available: true }; },
    async execute(input) { return { text: String(input?.text || "") }; },
    validateOutput(output) { return typeof output?.text === "string"; },
    ...overrides
  };
}

test("registers versioned capabilities and exposes metadata without executable functions", () => {
  const registry = new CapabilityRegistry().register(capability());
  assert.deepEqual(registry.list(), [{
    id: "documents.read",
    version: "1.0.0",
    execution: "local",
    owner: "third-party",
    tasks: ["document.read"],
    permissions: [],
    description: "",
    inputHint: ""
  }]);
});

test("rejects malformed capability contracts and duplicate identifiers", () => {
  const registry = new CapabilityRegistry();
  assert.throws(() => registry.register(capability({ version: "latest" })), /semantic version/);
  assert.throws(() => registry.register(capability({ execution: "ios-only" })), /execution kind/);
  assert.throws(() => registry.register(capability({ tasks: [] })), /supported tasks/);
  assert.throws(() => registry.register(capability({ permissions: ["Not A Permission"] })), /permission identifiers/);
  assert.throws(() => registry.register(capability({ execute: null })), /checkAvailability and execute/);
  registry.register(capability());
  assert.throws(() => registry.register(capability()), /already registered/);
});

test("requires explicit grants for declared permissions", async () => {
  const registry = new CapabilityRegistry().register(capability({
    permissions: ["files.read", "network.local"]
  }));
  const blocked = await registry.check({ id: "documents.read", task: "document.read" });
  assert.equal(blocked.available, false);
  assert.deepEqual(blocked.missingPermissions, ["files.read", "network.local"]);
  await assert.rejects(
    registry.run({ id: "documents.read", task: "document.read", input: {} }),
    error => error.code === "CAPABILITY_UNAVAILABLE"
  );
  const result = await registry.run({
    id: "documents.read",
    task: "document.read",
    input: { text: "private document" },
    context: { grantedPermissions: ["files.read", "network.local"] }
  });
  assert.equal(result.output.text, "private document");
});

test("checks real readiness and reports unavailable diagnostics", async () => {
  const registry = new CapabilityRegistry().register(capability({
    async checkAvailability() { return { available: false, reason: "Required model assets are missing." }; }
  }));
  const result = await registry.check({ id: "documents.read", task: "document.read" });
  assert.equal(result.available, false);
  assert.match(result.reason, /model assets are missing/);
});

test("does not run capabilities for unsupported tasks or unknown IDs", async () => {
  const registry = new CapabilityRegistry().register(capability());
  await assert.rejects(
    registry.run({ id: "documents.read", task: "image.generate" }),
    /does not support task/
  );
  await assert.rejects(
    registry.run({ id: "unknown.capability", task: "document.read" }),
    /not registered/
  );
});

test("honors cancellation before execution and passes the signal to active work", async () => {
  let executions = 0;
  const registry = new CapabilityRegistry().register(capability({
    async execute(input, context) {
      executions++;
      assert.ok(context.signal);
      return { text: "done" };
    }
  }));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    registry.run({ id: "documents.read", task: "document.read", input: {}, signal: controller.signal }),
    error => error.name === "AbortError"
  );
  assert.equal(executions, 0);
  const result = await registry.run({
    id: "documents.read", task: "document.read", input: {}, signal: new AbortController().signal
  });
  assert.equal(result.output.text, "done");
  assert.equal(executions, 1);
});

test("normalizes progress values and validates capability outputs", async () => {
  const reports = [];
  const registry = new CapabilityRegistry().register(capability({
    async execute(input, { onProgress }) {
      onProgress({ progress: 1.5, message: "Finished" });
      onProgress({ progress: -1, message: "Starting" });
      return { text: "valid" };
    }
  }));
  const result = await registry.run({
    id: "documents.read", task: "document.read", input: {},
    onProgress: progress => reports.push(progress)
  });
  assert.equal(result.output.text, "valid");
  assert.deepEqual(reports, [
    { progress: 1, message: "Finished" },
    { progress: 0, message: "Starting" }
  ]);

  const invalid = new CapabilityRegistry().register(capability({
    async execute() { return { binary: true }; }
  }));
  await assert.rejects(
    invalid.run({ id: "documents.read", task: "document.read", input: {} }),
    /invalid output/
  );
});

test("isolates readiness exceptions instead of claiming the capability is available", async () => {
  const registry = new CapabilityRegistry().register(capability({
    async checkAvailability() { throw new Error("GPU context lost"); }
  }));
  const result = await registry.check({ id: "documents.read" });
  assert.equal(result.available, false);
  assert.equal(result.reason, "GPU context lost");
});


test("lists bounded input hints for model-assisted capability planning", () => {
  const registry = new CapabilityRegistry();
  registry.register({
    id: "memory.note.read",
    version: "1.0.0",
    execution: "local",
    tasks: ["memory.read"],
    permissions: ["memory.read"],
    description: "Read one private note.",
    inputHint: "{ key: string }",
    async checkAvailability() { return { available: true }; },
    async execute(input) { return input; }
  });
  assert.equal(registry.list()[0].inputHint, "{ key: string }");
  assert.throws(() => registry.register({
    id: "memory.note.write",
    version: "1.0.0",
    execution: "local",
    tasks: ["memory.write"],
    permissions: [],
    inputHint: "x".repeat(1201),
    async checkAvailability() { return { available: true }; },
    async execute() { return {}; }
  }), /input hint/);
});


test("strict independence mode rejects third-party and non-local capabilities", async () => {
  const registry = new CapabilityRegistry({ independenceMode: true });
  registry.register({
    id: "plugin.local", version: "1.0.0", execution: "local", owner: "third-party",
    tasks: ["run"], permissions: [],
    async checkAvailability() { return { available: true }; },
    async execute() { return {}; }
  });
  registry.register({
    id: "freedom.local", version: "1.0.0", execution: "local", owner: "project-freedom",
    tasks: ["run"], permissions: [],
    async checkAvailability() { return { available: true }; },
    async execute() { return {}; }
  });
  assert.equal((await registry.check({ id: "plugin.local", task: "run" })).available, false);
  assert.match((await registry.check({ id: "plugin.local", task: "run" })).reason, /Strict independence/);
  assert.equal((await registry.check({ id: "freedom.local", task: "run" })).available, true);
  assert.equal(registry.list().find(item => item.id === "freedom.local").owner, "project-freedom");
});
