import { MemoryStore } from "../core/memory-store.js";
import { createNodeFileMemoryAdapter } from "../core/node-file-memory-adapter.js";
import { CapabilityRegistry } from "../core/capability-registry.js";
import { TaskOrchestrator } from "../core/task-orchestrator.js";
import { ModelRuntimeRegistry } from "../core/model-runtime.js";
import { createDesktopRuntime, createOpenAICompatibleLocalAdapter } from "./runtime.js";
import { createPairingManager } from "./pairing-manager.js";
import { createNodePairingDeviceStore } from "./pairing-device-store.js";
import path from "node:path";
import { inspectProject } from "./project-inspector.js";
import { createIsolatedPatchWorkspace } from "./patch-workspace.js";
import { createDevelopmentLearningStore } from "./development-learning-store.js";
import { runWorkspaceVerification } from "./sandboxed-test-runner.js";
import { runDevelopmentCycle } from "../core/development-cycle.js";
import { createModelDevelopmentStages } from "./model-development-stages.js";
import { runAgentTask } from "../core/agent-loop.js";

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
  ownedModelAdapter,
  projectDirectory,
  grantedPermissions = [],
  sandbox,
  developmentStages,
  independenceMode = false,
  ...httpOptions
} = {}) {
  if (typeof memoryDirectory !== "string" || !memoryDirectory.trim()) {
    throw new TypeError("A private workstation memory directory is required.");
  }
  if (typeof independenceMode !== "boolean") {
    throw new TypeError("independenceMode must be boolean.");
  }
  if (!Array.isArray(grantedPermissions) ||
      grantedPermissions.some(permission => ![
        "memory.notes.read",
        "memory.notes.write",
        "development.inspect",
        "development.patch",
        "development.verify",
        "development.cycle",
        "agent.tasks.run"
      ].includes(permission))) {
    throw new TypeError("Only recognized capability permissions can be granted to this runtime.");
  }

  const learning = createDevelopmentLearningStore(memoryDirectory);
  const pairing = createPairingManager({
    deviceStore: createNodePairingDeviceStore(path.join(memoryDirectory, "paired-devices.json"))
  });
  const memory = new MemoryStore({
    adapter: createNodeFileMemoryAdapter(memoryDirectory),
    namespace: "freedom.notes"
  });
  const capabilities = new CapabilityRegistry({ independenceMode });

  const patchWorkspaces = new Map();
  const PATCH_WORKSPACE_TTL_MS = 30 * 60 * 1000;
  async function closePatchWorkspace(workspaceId) {
    const session = patchWorkspaces.get(workspaceId);
    if (!session) return false;
    patchWorkspaces.delete(workspaceId);
    await session.workspace.close();
    return true;
  }
  async function expirePatchWorkspaces() {
    const now = Date.now();
    for (const [workspaceId, session] of patchWorkspaces) {
      if (session.expiresAt <= now) await closePatchWorkspace(workspaceId);
    }
  }



  capabilities.register({
    id: "memory.notes.read",
    version: "1.0.0",
    execution: "local",
    owner: "project-freedom",
    tasks: ["memory.read"],
    permissions: ["memory.notes.read"],
    description: "Read one note from private workstation memory.",
    inputHint: "{ key: string }",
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
    owner: "project-freedom",
    tasks: ["memory.write"],
    permissions: ["memory.notes.write"],
    description: "Write one JSON note to private workstation memory.",
    inputHint: "{ key: string, value: JSON }",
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

  if (projectDirectory !== undefined) {
    if (typeof projectDirectory !== "string" || !projectDirectory.trim()) {
      throw new TypeError("The selected project directory must be an explicit non-empty path.");
    }
    capabilities.register({
      id: "development.project.inspect",
      version: "1.0.0",
      execution: "local",
      owner: "project-freedom",
      tasks: ["development.inspect"],
      permissions: ["development.inspect"],
      description: "Create a bounded, read-only inventory of the explicitly selected project.",
      inputHint: "{} (no input fields)",
      async checkAvailability() { return { available: true }; },
      async execute() { return inspectProject(projectDirectory); },
      validateOutput(output) {
        return !!output && typeof output.rootLabel === "string" &&
          Number.isInteger(output.scannedEntries) && !!output.summary;
      }
    });
  }

  if (projectDirectory !== undefined) {
    capabilities.register({
      id: "development.patch.workspace",
      version: "1.0.0",
      execution: "local",
      owner: "project-freedom",
      tasks: [
        "development.workspace.create",
        "development.workspace.read",
        "development.workspace.write",
        "development.workspace.changes",
        "development.workspace.close"
      ],
      permissions: ["development.patch"],
      description: "Create and edit bounded disposable patch workspaces without modifying the selected project.",
      inputHint: "{ operation: 'create' } or { operation: 'read'|'write'|'changes'|'close', workspaceId, path?, content? }",
      async checkAvailability() { return { available: true }; },
      async execute(input) {
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            typeof input.operation !== "string") {
          throw new TypeError("A patch workspace operation is required.");
        }
        await expirePatchWorkspaces();
        if (input.operation === "create") {
          if (Object.keys(input).some(key => key !== "operation")) throw new TypeError("Unsupported workspace creation fields.");
          if (patchWorkspaces.size >= 3) throw new Error("The maximum of three active patch workspaces has been reached.");
          const workspace = await createIsolatedPatchWorkspace(projectDirectory);
          patchWorkspaces.set(workspace.id, { workspace, expiresAt: Date.now() + PATCH_WORKSPACE_TTL_MS });
          return {
            workspaceId: workspace.id,
            sourceLabel: workspace.sourceLabel,
            scannedFiles: workspace.scannedFiles,
            scannedEntries: workspace.scannedEntries,
            expiresInMs: PATCH_WORKSPACE_TTL_MS
          };
        }
        if (typeof input.workspaceId !== "string" || !patchWorkspaces.has(input.workspaceId)) {
          throw new TypeError("A valid active patch workspace ID is required.");
        }
        const session = patchWorkspaces.get(input.workspaceId);
        session.expiresAt = Date.now() + PATCH_WORKSPACE_TTL_MS;
        if (input.operation === "read") {
          if (Object.keys(input).some(key => !["operation", "workspaceId", "path"].includes(key)) ||
              typeof input.path !== "string") throw new TypeError("A workspace read requires one relative path.");
          const content = await session.workspace.readFile(input.path);
          return { path: input.path, content };
        }
        if (input.operation === "write") {
          if (Object.keys(input).some(key => !["operation", "workspaceId", "path", "content"].includes(key)) ||
              typeof input.path !== "string" || typeof input.content !== "string") {
            throw new TypeError("A workspace write requires a relative path and text content.");
          }
          return await session.workspace.writeFile(input.path, input.content);
        }
        if (input.operation === "changes") {
          if (Object.keys(input).some(key => !["operation", "workspaceId"].includes(key))) {
            throw new TypeError("Unsupported workspace change-list fields.");
          }
          return { changes: await session.workspace.listChanges() };
        }
        if (input.operation === "close") {
          if (Object.keys(input).some(key => !["operation", "workspaceId"].includes(key))) {
            throw new TypeError("Unsupported workspace close fields.");
          }
          return { closed: await closePatchWorkspace(input.workspaceId) };
        }
        throw new TypeError("Unsupported patch workspace operation.");
      },
      validateOutput(output) { return !!output && typeof output === "object"; }
    });
  }

  if (projectDirectory !== undefined) {
    capabilities.register({
      id: "development.workspace.verify",
      version: "1.0.0",
      execution: "local",
      owner: "project-freedom",
      tasks: ["development.workspace.verify"],
      permissions: ["development.verify"],
      description: "Run fixed Node.js or Swift package checks inside an explicitly supplied OS-level sandbox; never falls back to host execution.",
      inputHint: "{ workspaceId, profile: 'node-check'|'node-test'|'swift-test', files?, timeoutMs? }",
      async checkAvailability() {
        if (!sandbox || !["container", "os-sandbox"].includes(sandbox.isolation) ||
            typeof sandbox.run !== "function") {
          return { available: false, reason: "A verified OS-level sandbox adapter is not configured." };
        }
        if (typeof sandbox.checkAvailability !== "function") return { available: true };
        try {
          const status = await sandbox.checkAvailability();
          return status?.available === true
            ? { available: true }
            : {
                available: false,
                reason: typeof status?.reason === "string"
                  ? status.reason.slice(0, 240)
                  : "The configured sandbox adapter is not ready."
              };
        } catch {
          return { available: false, reason: "The configured sandbox adapter could not verify availability." };
        }
      },
      async execute(input) {
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some(key => !["workspaceId", "profile", "files", "timeoutMs"].includes(key)) ||
            typeof input.workspaceId !== "string" || !patchWorkspaces.has(input.workspaceId)) {
          throw new TypeError("Verification requires an active patch workspace and supported options.");
        }
        const session = patchWorkspaces.get(input.workspaceId);
        session.expiresAt = Date.now() + PATCH_WORKSPACE_TTL_MS;
        return runWorkspaceVerification({
          workspace: session.workspace,
          sandbox,
          profile: input.profile,
          files: input.files,
          timeoutMs: input.timeoutMs
        });
      },
      validateOutput(output) {
        return !!output && typeof output.ok === "boolean" &&
          ["unavailable", "cancelled", "passed", "failed", "timed_out"].includes(output.status);
      }
    });
  }

  if (projectDirectory !== undefined) {
    capabilities.register({
      id: "development.improvement.cycle",
      version: "1.0.0",
      execution: "local",
      owner: "project-freedom",
      tasks: ["development.cycle.run"],
      permissions: ["development.cycle"],
      description: "Run a bounded inspect-diagnose-propose-verify-measure cycle. It can produce reviewable proposals only; it cannot apply patches, merge, or deploy.",
      inputHint: "{ task: string, taskCategory?: coding|testing|performance|reliability|documentation }",
      async checkAvailability() {
        const stageNames = ["inspect", "diagnose", "propose", "verify", "measure"];
        const stagesReady = developmentStages &&
          stageNames.every(name => typeof developmentStages[name] === "function");
        let sandboxReady = sandbox &&
          ["container", "os-sandbox"].includes(sandbox.isolation) &&
          typeof sandbox.run === "function";
        if (sandboxReady && typeof sandbox.checkAvailability === "function") {
          try {
            sandboxReady = (await sandbox.checkAvailability()).available === true;
          } catch {
            sandboxReady = false;
          }
        }
        if (!stagesReady || !sandboxReady) {
          return { available: false, reason: "All five trusted stage adapters and an OS-level sandbox adapter are required, and the configured sandbox must be available." };
        }
        if (typeof developmentStages.checkAvailability === "function") {
          return developmentStages.checkAvailability();
        }
        return { available: true };
      },
      async execute(input, { signal } = {}) {
        const categories = new Set(["coding", "testing", "performance", "reliability", "documentation"]);
        if (!input || typeof input !== "object" || Array.isArray(input) ||
            Object.keys(input).some(key => !["task", "taskCategory"].includes(key)) ||
            typeof input.task !== "string" || input.task.trim().length < 8 ||
            (input.taskCategory !== undefined && !categories.has(input.taskCategory))) {
          throw new TypeError("A concrete development-cycle task and supported optional category are required.");
        }
        const stages = {
          ...developmentStages,
          verify: context => developmentStages.verify({ ...context, sandbox })
        };
        try {
          const result = await runDevelopmentCycle({
            task: input.task,
            taskCategory: input.taskCategory,
            stages,
            signal
          });
          const context = result.proposal ? {
            taskCategory: result.proposal.taskCategory,
            patchSha256: result.proposal.patchSha256,
            changedFiles: result.proposal.changedFiles.length,
            testsPassed: result.proposal.tests.length,
            testsFailed: 0,
            baselineScore: result.proposal.metrics.kind === "benchmark"
              ? result.proposal.metrics.baseline : null,
            candidateScore: result.proposal.metrics.kind === "benchmark"
              ? result.proposal.metrics.candidate : null
          } : (result.learningContext || {});
          const isReviewable = result.status === "reviewable";
          const reasonCode = isReviewable ? "success"
            : result.status === "cancelled" ? "cancelled"
            : result.stage === "verify" ? "test_failure"
            : result.stage === "policy" && /regressed/i.test(result.reason || "") ? "regression"
            : result.stage === "policy" ? "policy_block" : "manual_review";
          const outcome = isReviewable ? "accepted_for_review"
            : result.status === "cancelled" ? "abandoned"
            : ["verify", "policy"].includes(result.stage) ? "rejected" : "abandoned";
          try {
            const record = await learning.append({
              taskCategory: context.taskCategory || input.taskCategory || "coding",
              patchSha256: context.patchSha256 ?? null,
              changedFiles: context.changedFiles ?? 0,
              testsPassed: context.testsPassed ?? null,
              testsFailed: context.testsFailed ?? null,
              baselineScore: context.baselineScore ?? null,
              candidateScore: context.candidateScore ?? null,
              outcome,
              reasonCode
            });
            return {
              ...result,
              learningRecord: { id: record.id, hash: record.hash },
              audit: [...result.audit, {
                stage: "learning",
                status: "passed",
                detail: "Structured development outcome was persisted without prompts, source contents, or diffs."
              }]
            };
          } catch {
            if (!isReviewable) {
              return {
                ...result,
                audit: [...result.audit, {
                  stage: "learning",
                  status: "failed",
                  detail: "The structured outcome could not be persisted; no sensitive task content was retained."
                }]
              };
            }
            return {
              status: "blocked",
              stage: "learning",
              reason: "The reviewable proposal could not be persisted to the local development learning store.",
              applyAuthorized: false,
              audit: [...result.audit, {
                stage: "learning",
                status: "failed",
                detail: "Local learning-record persistence failed; no reviewable proposal was returned."
              }]
            };
          }
        } finally {
          if (typeof developmentStages.cleanup === "function") {
            try { await developmentStages.cleanup(); } catch { /* cleanup failure never authorizes patch application */ }
          }
        }
      },
      validateOutput(output) {
        return !!output && (
          output.status === "blocked" ||
          (output.status === "reviewable" && output.applyAuthorized === false)
        );
      }
    });
  }

  const orchestrator = new TaskOrchestrator({
    capabilities,
    maxSteps: 8,
    maxConcurrency: 2
  });
  const models = new ModelRuntimeRegistry();
  if (ownedModelAdapter !== undefined) models.register(ownedModelAdapter);
  if (model !== undefined) {
    models.register(createOpenAICompatibleLocalAdapter({
      endpoint: modelEndpoint,
      model,
      ...(modelTimeoutMs === undefined ? {} : { timeoutMs: modelTimeoutMs })
    }));
  }
  if (!developmentStages && projectDirectory &&
      (model !== undefined || ownedModelAdapter !== undefined) && sandbox) {
    developmentStages = createModelDevelopmentStages({
      models, projectDirectory, sandbox, independenceMode
    });
  }

  capabilities.register({
    id: "agent.task.run",
    version: "1.0.0",
    execution: "local",
    owner: "project-freedom",
    tasks: ["agent.run"],
    permissions: ["agent.tasks.run"],
    description: "Plan and execute a bounded multi-step task using only currently available, permission-granted Project Freedom capabilities.",
    inputHint: "{ task: string }",
    async checkAvailability() {
      const readiness = await models.resolve({
        task: "text.generate",
        preferredExecution: ["local", "user-hosted"],
        independenceMode
      });
      return readiness.available
        ? { available: true }
        : { available: false, reason: readiness.reason || "No permitted local model runtime is available." };
    },
    async execute(input, context = {}) {
      return runAgentTask({
        task: input?.task,
        models,
        memory,
        capabilities,
        grantedPermissions: Array.isArray(context.context?.grantedPermissions)
          ? context.context.grantedPermissions : grantedPermissions,
        independenceMode,
        signal: context.signal,
        onProgress: context.onProgress
      });
    },
    validateOutput(output) {
      return !!output && ["completed", "partial", "failed"].includes(output.status) &&
        typeof output.goal === "string" && typeof output.summary === "string" &&
        Array.isArray(output.plan) && !!output.execution && Array.isArray(output.execution.steps);
    }
  });

  const server = createDesktopRuntime({
    modelRuntime: models,
    capabilityRegistry: capabilities,
    taskOrchestrator: orchestrator,
    pairingManager: pairing,
    grantedPermissions: [...new Set(grantedPermissions)],
    independenceMode,
    ...httpOptions
  });

  return {
    ...server,
    async close() {
      await server.close();
      await models.disposeAll();
      for (const workspaceId of [...patchWorkspaces.keys()]) {
        await closePatchWorkspace(workspaceId);
      }
    },
    memory,
    learning,
    pairing,
    capabilities,
    orchestrator,
    models
  };
}
