import test from "node:test";
import assert from "node:assert/strict";
import { ModelRuntimeRegistry } from "../core/model-runtime.js";

function adapter(id, execution, available = true, text = "local response") {
  return {
    id, execution, tasks: ["chat"],
    async checkAvailability() { return { available, reason: available ? undefined : "Model not loaded." }; },
    async generate() { return { text, model: id }; }
  };
}

test("prefers local inference and reports the selected adapter", async () => {
  const registry = new ModelRuntimeRegistry()
    .register(adapter("local.webgpu", "local"))
    .register(adapter("home.llamacpp", "user-hosted"))
    .register(adapter("cloud.provider", "hosted"));
  const result = await registry.generate({ task: "chat", prompt: "hello" });
  assert.deepEqual(
    { text: result.text, adapterId: result.adapterId, execution: result.execution },
    { text: "local response", adapterId: "local.webgpu", execution: "local" }
  );
});

test("does not silently fall back to hosted inference", async () => {
  const registry = new ModelRuntimeRegistry()
    .register(adapter("local.webgpu", "local", false))
    .register(adapter("cloud.provider", "hosted"));
  await assert.rejects(
    registry.generate({ task: "chat", prompt: "hello" }),
    error => error.code === "MODEL_RUNTIME_UNAVAILABLE" &&
      /Hosted inference was not enabled/.test(error.message)
  );
});

test("hosted inference is considered only after explicit opt-in", async () => {
  const registry = new ModelRuntimeRegistry().register(adapter("cloud.provider", "hosted"));
  const blocked = await registry.resolve({ task: "chat" });
  assert.equal(blocked.available, false);
  const allowed = await registry.resolve({ task: "chat", allowHosted: true });
  assert.equal(allowed.available, true);
  assert.equal(allowed.adapterId, "cloud.provider");
});

test("continues to another permitted local adapter when one is unavailable", async () => {
  const registry = new ModelRuntimeRegistry()
    .register(adapter("local.webgpu", "local", false))
    .register(adapter("home.llamacpp", "user-hosted", true, "workstation response"));
  const result = await registry.generate(
    { task: "chat", prompt: "hello" },
    { preferredExecution: ["local", "user-hosted"] }
  );
  assert.equal(result.text, "workstation response");
  assert.equal(result.execution, "user-hosted");
  assert.equal(result.adapterId, "home.llamacpp");
});

test("bounds adapter availability checks and records timeout diagnostics", async () => {
  const registry = new ModelRuntimeRegistry().register({
    id: "local.unresponsive", execution: "local", tasks: ["chat"],
    async checkAvailability(_context, options) {
      return new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    },
    async generate() { return { text: "should not run" }; }
  });
  const result = await registry.resolve({ task: "chat", availabilityTimeoutMs: 10 });
  assert.equal(result.available, false);
  assert.match(result.diagnostics[0].reason, /timed out/i);
});

test("does not switch from local to user-hosted execution unless explicitly requested", async () => {
  const registry = new ModelRuntimeRegistry()
    .register(adapter("local.freedom", "local", false))
    .register(adapter("home.runtime", "user-hosted", true));
  const blocked = await registry.resolve({ task: "chat" });
  assert.equal(blocked.available, false);
  const explicit = await registry.resolve({
    task: "chat",
    preferredExecution: ["local", "user-hosted"]
  });
  assert.equal(explicit.available, true);
  assert.equal(explicit.adapterId, "home.runtime");
});

test("passes cancellation to adapters and enforces a generation deadline", async () => {
  const registry = new ModelRuntimeRegistry().register({
    id: "local.hanging", execution: "local", owner: "project-freedom", tasks: ["chat"],
    async checkAvailability() { return true; },
    async generate(_request, options) {
      return new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    }
  });
  await assert.rejects(
    registry.generate({ task: "chat", prompt: "hello" }, { timeoutMs: 10 }),
    error => error.code === "MODEL_GENERATION_TIMEOUT"
  );
});

test("honors cancellation that arrives while adapter availability is being checked", async () => {
  const controller = new AbortController();
  const registry = new ModelRuntimeRegistry().register({
    id: "local.delayed", execution: "local", tasks: ["chat"],
    async checkAvailability() {
      controller.abort();
      return true;
    },
    async generate() { throw new Error("Generation should not start after cancellation."); }
  });
  await assert.rejects(
    registry.generate(
      { task: "chat", prompt: "hello" },
      { signal: controller.signal }
    ),
    error => error.name === "AbortError"
  );
});

test("rejects oversized prompts and invalid model deadlines", async () => {
  const registry = new ModelRuntimeRegistry().register(adapter("local.ready", "local"));
  await assert.rejects(
    registry.generate({ task: "chat", prompt: "x".repeat(1_000_001) }),
    /1,000,000 characters/
  );
  await assert.rejects(
    registry.generate({ task: "chat", prompt: "hello" }, { timeoutMs: 0 }),
    /timeout must be/
  );
});

test("enforces a bounded model output token budget", async () => {
  const local = adapter("local.webgpu", "local");
  let receivedOptions;
  local.generate = async (_request, options) => {
    receivedOptions = options;
    return { text: "local response", model: local.id };
  };
  const registry = new ModelRuntimeRegistry().register(local);
  await assert.rejects(
    registry.generate({ task: "chat", prompt: "hello" }, { maxOutputTokens: 0 }),
    /output token limit/
  );
  await assert.rejects(
    registry.generate({ task: "chat", prompt: "hello" }, { maxOutputTokens: 8193 }),
    /output token limit/
  );
  const result = await registry.generate(
    { task: "chat", prompt: "hello" },
    { maxOutputTokens: 128 }
  );
  assert.equal(result.text, "local response");
  assert.equal(receivedOptions.maxOutputTokens, 128);
});

test("validates adapter contracts and model outputs", async () => {
  const registry = new ModelRuntimeRegistry();
  assert.throws(() => registry.register({ id: "bad", execution: "local", tasks: [] }), /supported tasks/);
  const broken = {
    id: "broken.adapter", execution: "local", tasks: ["chat"],
    async checkAvailability() { return true; },
    async generate() { return {}; }
  };
  registry.register(broken);
  await assert.rejects(
    registry.generate({ task: "chat", prompt: "hello" }),
    /returned an invalid result/
  );
});

test("reports unavailable adapters and their readiness diagnostics", async () => {
  const registry = new ModelRuntimeRegistry().register(adapter("local.webgpu", "local", false));
  const result = await registry.resolve({ task: "chat" });
  assert.equal(result.available, false);
  assert.equal(result.diagnostics[0].reason, "Model not loaded.");
  assert.match(result.reason, /Hosted inference was not enabled/);
});


test("independence mode rejects third-party local and user-hosted runtimes", async () => {
  const registry = new ModelRuntimeRegistry()
    .register(adapter("local.webgpu", "local"))
    .register(adapter("home.llamacpp", "user-hosted"));
  const result = await registry.resolve({
    task: "chat",
    independenceMode: true,
    preferredExecution: ["local", "user-hosted"]
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /Project Freedom-owned local model runtime/);
  assert.equal(result.diagnostics.length, 2);
  assert.ok(result.diagnostics.every(item => /Independence mode/.test(item.reason)));
});

test("independence mode permits only explicitly Project Freedom-owned local runtimes", async () => {
  const registry = new ModelRuntimeRegistry()
    .register({ ...adapter("local.freedom", "local"), owner: "project-freedom" })
    .register({ ...adapter("local.external", "local"), owner: "third-party" })
    .register({ ...adapter("cloud.freedom", "hosted"), owner: "project-freedom" });
  const result = await registry.generate(
    { task: "chat", prompt: "hello" },
    { independenceMode: true, allowHosted: true }
  );
  assert.equal(result.adapterId, "local.freedom");
  assert.equal(result.execution, "local");
});

test("adapter ownership metadata is validated and defaults to third-party", () => {
  const registry = new ModelRuntimeRegistry()
    .register(adapter("local.external", "local"));
  assert.equal(registry.list()[0].owner, "third-party");
  assert.throws(
    () => registry.register({ ...adapter("bad.owner", "local"), owner: "vendor-controlled" }),
    /Unsupported adapter owner/
  );
});


test("disposes registered local model resources during runtime shutdown", async () => {
  let disposed = 0;
  const registry = new ModelRuntimeRegistry().register({
    ...adapter("local.disposable", "local"),
    owner: "project-freedom",
    async dispose() { disposed += 1; }
  });
  const result = await registry.disposeAll();
  assert.equal(disposed, 1);
  assert.equal(result.disposed, 1);
  assert.deepEqual(result.failures, []);
});
