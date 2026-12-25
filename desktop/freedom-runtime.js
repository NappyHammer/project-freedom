import { MemoryStore } from "../core/memory-store.js";
import { createNodeFileMemoryAdapter } from "../core/node-file-memory-adapter.js";
import { CapabilityRegistry } from "../core/capability-registry.js";
import { TaskOrchestrator } from "../core/task-orchestrator.js";
import { ModelRuntimeRegistry } from "../core/model-runtime.js";
import { createDesktopRuntime, createOpenAICompatibleLocalAdapter } from "./runtime.js";
import { createPairingManager } from "./pairing-manager.js";
import { createNodePairingDeviceStore } from "./pairing-device-store.js";
import path from "node:path";

const NOTE_KEY = /^[a-z0-9][a-z0-9._-]{0,127}$/;

function validateNoteInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("A note operation requires an object input.");
  }
  if (typeof input.key !== "string" || !NOTE_KEY.test(input.key)) {
    throw new TypeError("Note keys must be stable lowercase identifiers.");
  }
}

export function createFreedomDesktopRuntime({
  memoryDirectory,
  modelEndpoint = "http://127.0.0.1:11434/v1",
  model,
  modelTimeoutMs,
  grantedPermissions = [],
  ...httpOptions
} = {}) {
  if (typeof memoryDirectory !== "string" || !memoryDirectory.trim()) {
    throw new TypeError("A private workstation memory directory is required.");
  }
  if (!Array.isArray(grantedPermissions) ||
      grantedPermissions.some(permission => ![
        "memory.notes.read",
        "memory.notes.write"
      ].includes(permission))) {
    throw new TypeError("Only recognized memory permissions can be granted to this runtime.");
  }

  const pairing = createPairingManager({
    deviceStore: createNodePairingDeviceStore(path.join(memoryDirectory, "paired-devices.json"))
  });
  const memory = new MemoryStore({
    adapter: createNodeFileMemoryAdapter(memoryDirectory),
    namespace: "freedom.notes"
  });
  const capabilities = new CapabilityRegistry();

  capabilities.register({
    id: "memory.notes.read",
    version: "1.0.0",
    execution: "local",
    tasks: ["memory.read"],
    permissions: ["memory.notes.read"],
    description: "Read one note from private workstation memory.",
    async checkAvailability() { return { available: true }; },
    async execute(input) {
      validateNoteInput(input);
      return { key: input.key, value: await memory.get(input.key) };
    },
    validateOutput(output) {
      return !!output && typeof output.key === "string" &&
        Object.hasOwn(output, "value");
    }
  });

  capabilities.register({
    id: "memory.notes.write",
    version: "1.0.0",
    execution: "local",
    tasks: ["memory.write"],
    permissions: ["memory.notes.write"],
    description: "Write one JSON note to private workstation memory.",
    async checkAvailability() { return { available: true }; },
    async execute(input) {
      validateNoteInput(input);
      if (!Object.hasOwn(input, "value")) {
        throw new TypeError("A note write requires a value.");
      }
      await memory.set(input.key, input.value);
      return { key: input.key, saved: true };
    },
    validateOutput(output) {
      return !!output && typeof output.key === "string" && output.saved === true;
    }
  });

  const orchestrator = new TaskOrchestrator({
    capabilities,
    maxSteps: 8,
    maxConcurrency: 2
  });
  const models = new ModelRuntimeRegistry();
  if (model !== undefined) {
    models.register(createOpenAICompatibleLocalAdapter({
      endpoint: modelEndpoint,
      model,
      ...(modelTimeoutMs === undefined ? {} : { timeoutMs: modelTimeoutMs })
    }));
  }

  const server = createDesktopRuntime({
    modelRuntime: models,
    capabilityRegistry: capabilities,
    taskOrchestrator: orchestrator,
    pairingManager: pairing,
    grantedPermissions: [...new Set(grantedPermissions)],
    ...httpOptions
  });

  return {
    ...server,
    memory,
    pairing,
    capabilities,
    orchestrator,
    models
  };
}
