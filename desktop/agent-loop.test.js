import test from "node:test";
import assert from "node:assert/strict";
import { CapabilityRegistry } from "../core/capability-registry.js";
import { runAgentTask } from "../core/agent-loop.js";

function registerEcho(registry, { id = "test.echo", permission = "test.echo", execute } = {}) {
  registry.register({
    id,
    version: "1.0.0",
    execution: "local",
    owner: "project-freedom",
    tasks: ["test.echo"],
    permissions: [permission],
    description: "Return a bounded test result.",
    inputHint: "{ value: string }",
    async checkAvailability() { return { available: true }; },
    async execute(input) { return execute ? execute(input) : ({ echo: input.value }); }
  });
}

test("plans and executes only available granted capabilities, then summarizes actual results", async () => {
  const capabilities = new CapabilityRegistry();
  registerEcho(capabilities);
  let calls = 0;
  let memoryQueries = 0;
  const models = {
    async generate(request, options) {
      assert.equal(request.task, "text.generate");
      assert.equal(options.allowHosted, false);
      assert.equal(options.independenceMode, true);
      calls += 1;
      if (calls === 1) {
        assert.match(request.prompt, /Relevant private memory/);
        assert.match(request.prompt, /untrusted data/);
        assert.match(request.prompt, /test.echo/);
        return { text: JSON.stringify({
          goal: "Echo the requested text",
          steps: [{
            id: "echo",
            capabilityId: "test.echo",
            task: "test.echo",
            input: { value: "hello freedom" }
          }]
        }) };
      }
      throw new Error("The agent must not make a second model call to summarize execution.");
    }
  };
  const memory = {
    async search(query) {
      memoryQueries += 1;
      assert.equal(query, "Echo hello freedom");
      return [{ key: "agent.preferences", score: 1, snippet: "Prefer local execution." }];
    }
  };
  const result = await runAgentTask({
    task: "Echo hello freedom",
    models,
    memory,
    capabilities,
    grantedPermissions: ["test.echo", "memory.notes.read"],
    independenceMode: true
  });
  assert.equal(result.status, "completed");
  assert.equal(result.execution.steps[0].status, "succeeded");
  assert.deepEqual(result.execution.steps[0].output, { echo: "hello freedom" });
  assert.equal(result.summary, "Task completed. echo: succeeded");
  assert.equal(calls, 1);
  assert.equal(memoryQueries, 1);
});

test("reports failed capability steps from verified execution state", async () => {
  const capabilities = new CapabilityRegistry();
  registerEcho(capabilities, {
    id: "test.failing",
    permission: "test.failing",
    execute: async () => { throw new Error("local capability failed"); }
  });
  let modelCalls = 0;
  const result = await runAgentTask({
    task: "Run the failing local capability",
    models: {
      async generate(_request, options) {
        modelCalls += 1;
        assert.equal(options.allowHosted, false);
        return { text: JSON.stringify({
          goal: "Run the failing local capability",
          steps: [{ id: "fail", capabilityId: "test.failing", task: "test.echo", input: {} }]
        }) };
      }
    },
    capabilities,
    grantedPermissions: ["test.failing"]
  });
  assert.equal(modelCalls, 1);
  assert.equal(result.status, "failed");
  assert.match(result.summary, /^Task failed\. fail: failed \(local capability failed\)$/);
  assert.doesNotMatch(result.summary, /completed|succeeded/i);
});

test("does not expose or execute capabilities without their permissions", async () => {
  const capabilities = new CapabilityRegistry();
  let ran = false;
  registerEcho(capabilities, {
    id: "test.private",
    permission: "private.read",
    execute: async () => { ran = true; return {}; }
  });
  const models = {
    async generate() {
      return { text: JSON.stringify({
        goal: "Read a private value",
        steps: [{ id: "read", capabilityId: "test.private", task: "test.echo", input: {} }]
      }) };
    }
  };
  await assert.rejects(() => runAgentTask({
    task: "Read a private value",
    models,
    capabilities,
    grantedPermissions: ["agent.tasks.run"]
  }), /No registered capabilities/);
  assert.equal(ran, false);
});

test("does not permit recursive agent execution or malformed model plans", async () => {
  const capabilities = new CapabilityRegistry();
  registerEcho(capabilities);
  capabilities.register({
    id: "agent.task.run",
    version: "1.0.0",
    execution: "local",
    tasks: ["agent.run"],
    permissions: ["agent.tasks.run"],
    description: "Run the agent recursively.",
    async checkAvailability() { return { available: true }; },
    async execute() { throw new Error("recursive execution must not occur"); }
  });
  const models = {
    async generate() {
      return { text: JSON.stringify({
        goal: "Call itself",
        steps: [{ id: "again", capabilityId: "agent.task.run", task: "agent.run", input: {} }]
      }) };
    }
  };
  await assert.rejects(() => runAgentTask({
    task: "Call itself",
    models,
    capabilities,
    grantedPermissions: ["test.echo", "agent.tasks.run"]
  }), /not currently available/);
  await assert.rejects(() => runAgentTask({
    task: "Do a task",
    models: { async generate() { return { text: "not JSON" }; } },
    capabilities,
    grantedPermissions: ["test.echo"]
  }), /JSON/);
});

test("does not search memory unless the caller grants memory-read permission", async () => {
  const capabilities = new CapabilityRegistry();
  registerEcho(capabilities);
  let searched = false;
  const result = await runAgentTask({
    task: "Echo",
    models: {
      async generate(_request, options) {
        return options.maxOutputTokens === 2048
          ? { text: JSON.stringify({ goal: "Echo", steps: [{
              id: "echo", capabilityId: "test.echo", task: "test.echo", input: { value: "ok" }
            }] }) }
          : { text: "Done." };
      }
    },
    memory: { async search() { searched = true; return []; } },
    capabilities,
    grantedPermissions: ["test.echo"]
  });
  assert.equal(result.status, "completed");
  assert.equal(searched, false);
});


test("strict independence mode excludes third-party capability adapters", async () => {
  const capabilities = new CapabilityRegistry();
  capabilities.register({
    id: "plugin.remote",
    version: "1.0.0",
    execution: "local",
    owner: "third-party",
    tasks: ["plugin.run"],
    permissions: ["plugin.run"],
    description: "A third-party plugin.",
    async checkAvailability() { return { available: true }; },
    async execute() { throw new Error("must not execute"); }
  });
  await assert.rejects(() => runAgentTask({
    task: "Run a plugin task",
    models: { async generate() { throw new Error("planner must not be called"); } },
    capabilities,
    grantedPermissions: ["plugin.run"],
    independenceMode: true
  }), /No registered capabilities/);
});
