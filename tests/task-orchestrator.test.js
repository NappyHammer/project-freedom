import test from "node:test";
import assert from "node:assert/strict";
import { CapabilityRegistry } from "../core/capability-registry.js";
import { TaskOrchestrator } from "../core/task-orchestrator.js";

function registryWith(handlers = {}) {
  const registry = new CapabilityRegistry();
  for (const [id, handler] of Object.entries(handlers)) {
    registry.register({
      id,
      version: "1.0.0",
      execution: "local",
      tasks: ["run"],
      permissions: [],
      async checkAvailability() { return { available: true }; },
      async execute(input, context) { return handler(input, context); }
    });
  }
  return registry;
}

test("runs dependent steps in order and passes predecessor outputs forward", async () => {
  const order = [];
  const capabilities = registryWith({
    "task.first": async () => { order.push("first"); return { value: 2 }; },
    "task.second": async (input, { context: { dependencyOutputs } }) => {
      order.push("second");
      return { value: dependencyOutputs.first.value * input.factor };
    }
  });
  const orchestrator = new TaskOrchestrator({ capabilities });
  const result = await orchestrator.run({
    plan: [
      { id: "first", capabilityId: "task.first", task: "run", input: {} },
      { id: "second", capabilityId: "task.second", task: "run", input: { factor: 4 }, dependsOn: ["first"] }
    ]
  });
  assert.deepEqual(order, ["first", "second"]);
  assert.equal(result.status, "completed");
  assert.equal(result.steps[1].output.value, 8);
});

test("runs independent steps concurrently up to the configured limit", async () => {
  let active = 0;
  let peak = 0;
  const handler = async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    return { ok: true };
  };
  const capabilities = registryWith({ "task.one": handler, "task.two": handler, "task.three": handler, "task.four": handler });
  const orchestrator = new TaskOrchestrator({ capabilities, maxConcurrency: 2 });
  const plan = ["one", "two", "three", "four"].map((name, index) => ({
    id: name, capabilityId: "task." + name, task: "run", input: { index }
  }));
  const result = await orchestrator.run({ plan });
  assert.equal(result.status, "completed");
  assert.equal(peak, 2);
});

test("skips dependent steps after a prerequisite fails but completes independent work", async () => {
  const capabilities = registryWith({
    "task.fail": async () => { throw new Error("planned failure"); },
    "task.dependent": async () => ({ shouldNotRun: true }),
    "task.independent": async () => ({ ok: true })
  });
  const result = await new TaskOrchestrator({ capabilities }).run({
    plan: [
      { id: "failure", capabilityId: "task.fail", task: "run" },
      { id: "dependent", capabilityId: "task.dependent", task: "run", dependsOn: ["failure"] },
      { id: "independent", capabilityId: "task.independent", task: "run" }
    ]
  });
  assert.equal(result.status, "partial");
  assert.equal(result.steps.find(step => step.id === "failure").status, "failed");
  assert.equal(result.steps.find(step => step.id === "dependent").status, "skipped");
  assert.equal(result.steps.find(step => step.id === "independent").status, "succeeded");
});

test("rejects malformed plans, missing dependencies, and dependency cycles", async () => {
  const orchestrator = new TaskOrchestrator({ capabilities: registryWith({ "task.one": async () => ({}) }) });
  await assert.rejects(orchestrator.run({ plan: [] }), /must contain/);
  await assert.rejects(orchestrator.run({ plan: [{ id: "same", capabilityId: "task.one", task: "run" }, { id: "same", capabilityId: "task.one", task: "run" }] }), /unique stable id/);
  await assert.rejects(orchestrator.run({ plan: [{ id: "one", capabilityId: "task.one", task: "run", dependsOn: ["missing"] }] }), /invalid dependency/);
  await assert.rejects(orchestrator.run({ plan: [
    { id: "one", capabilityId: "task.one", task: "run", dependsOn: ["two"] },
    { id: "two", capabilityId: "task.one", task: "run", dependsOn: ["one"] }
  ] }), /dependency cycle/);
});

test("enforces bounded plan and concurrency configuration", () => {
  const capabilities = registryWith({ "task.one": async () => ({}) });
  assert.throws(() => new TaskOrchestrator({ capabilities, maxSteps: 100 }), /limits/);
  assert.throws(() => new TaskOrchestrator({ capabilities, maxConcurrency: 0 }), /limits/);
  assert.throws(() => new TaskOrchestrator({}), /capability registry/);
});

test("skips dependents when a capability cancels independently", async () => {
  const capabilities = registryWith({
    "task.cancel": async () => { const error = new Error("stopped"); error.name = "AbortError"; throw error; },
    "task.dependent": async () => ({ shouldNotRun: true })
  });
  const result = await new TaskOrchestrator({ capabilities }).run({
    plan: [
      { id: "cancelled", capabilityId: "task.cancel", task: "run" },
      { id: "dependent", capabilityId: "task.dependent", task: "run", dependsOn: ["cancelled"] }
    ]
  });
  assert.equal(result.status, "failed");
  assert.equal(result.steps[0].status, "cancelled");
  assert.equal(result.steps[1].status, "skipped");
});

test("honors cancellation before scheduling work", async () => {
  let ran = false;
  const capabilities = registryWith({ "task.one": async () => { ran = true; return {}; } });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    new TaskOrchestrator({ capabilities }).run({
      plan: [{ id: "one", capabilityId: "task.one", task: "run" }],
      signal: controller.signal
    }),
    error => error.name === "AbortError"
  );
  assert.equal(ran, false);
});

test("emits step progress and reports an all-failed plan accurately", async () => {
  const capabilities = registryWith({ "task.one": async (_input, { onProgress }) => {
    onProgress({ progress: 0.5, message: "Halfway" });
    throw new Error("failed");
  } });
  const progress = [];
  const result = await new TaskOrchestrator({ capabilities }).run({
    plan: [{ id: "one", capabilityId: "task.one", task: "run" }],
    onProgress: value => progress.push(value)
  });
  assert.equal(result.status, "failed");
  assert.ok(progress.some(item => item.status === "running" && item.progress?.progress === 0.5));
  assert.equal(result.steps[0].error, "failed");
});


test("resolves explicit predecessor output references into later step inputs", async () => {
  let received;
  const capabilities = registryWith({
    "task.create": async () => ({ workspaceId: "workspace-123" }),
    "task.write": async input => { received = input; return { written: true }; }
  });
  const result = await new TaskOrchestrator({ capabilities, maxConcurrency: 1 }).run({
    plan: [
      { id: "create", capabilityId: "task.create", task: "run", input: {} },
      {
        id: "write", capabilityId: "task.write", task: "run",
        dependsOn: ["create"],
        input: { workspaceId: { $from: "create", path: "workspaceId" }, path: "src/app.js" }
      }
    ]
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(received, { workspaceId: "workspace-123", path: "src/app.js" });
});

test("fails closed on undeclared and unsafe predecessor output references", async () => {
  let ran = false;
  const capabilities = registryWith({
    "task.create": async () => ({ workspaceId: "workspace-123" }),
    "task.write": async () => { ran = true; return {}; }
  });
  const result = await new TaskOrchestrator({ capabilities, maxConcurrency: 1 }).run({
    plan: [
      { id: "create", capabilityId: "task.create", task: "run", input: {} },
      {
        id: "write", capabilityId: "task.write", task: "run",
        input: { workspaceId: { $from: "create", path: "__proto__.polluted" } }
      }
    ]
  });
  assert.equal(result.status, "partial");
  assert.equal(result.steps[1].status, "failed");
  assert.equal(ran, false);
});
