import { TaskOrchestrator } from "./task-orchestrator.js";

const DEFAULT_MAX_STEPS = 8;
const MAX_PLAN_INPUT_BYTES = 64 * 1024;

function parsePlanResponse(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 * 1024) {
    throw new TypeError("The local planner returned an empty or oversized response.");
  }
  const source = value.trim();
  if (source.startsWith("```")) throw new TypeError("The local planner must return raw JSON without Markdown fences.");
  let parsed;
  try { parsed = JSON.parse(source); }
  catch { throw new TypeError("The local planner response is not valid JSON."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("The local planner must return a JSON object.");
  }
  return parsed;
}

function serializeBounded(value, maximum = 4000) {
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === "string" ? serialized.slice(0, maximum) : "null";
  } catch {
    return "[unserializable capability output]";
  }
}

function fallbackSummary(execution) {
  const lines = execution.steps.map(step =>
    step.id + ": " + step.status + (step.error ? " (" + step.error + ")" : "")
  );
  return "Task " + execution.status + ". " + lines.join("; ");
}

/**
 * A bounded model-assisted planner. Models may select only currently
 * available, explicitly permission-granted capabilities; execution is
 * delegated to the capability registry and task orchestrator.
 */
export async function runAgentTask({
  task,
  models,
  memory,
  capabilities,
  grantedPermissions = [],
  independenceMode = false,
  maxSteps = DEFAULT_MAX_STEPS,
  signal,
  onProgress
} = {}) {
  if (typeof task !== "string" || !task.trim() || task.length > 2000) {
    throw new TypeError("Agent tasks must be non-empty and at most 2000 characters.");
  }
  if (!models || typeof models.generate !== "function" ||
      !capabilities || typeof capabilities.list !== "function" ||
      typeof capabilities.check !== "function" || typeof capabilities.run !== "function") {
    throw new TypeError("Agent execution requires a model runtime and capability registry.");
  }
  if (!Array.isArray(grantedPermissions) ||
      grantedPermissions.some(permission => typeof permission !== "string") ||
      typeof independenceMode !== "boolean" ||
      !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > DEFAULT_MAX_STEPS) {
    throw new TypeError("Agent execution limits or permission context are invalid.");
  }
  if (signal?.aborted) {
    const error = new Error("Agent execution was cancelled.");
    error.name = "AbortError";
    throw error;
  }

  const permissionSet = new Set(grantedPermissions);
  const availableCapabilities = [];
  for (const capability of capabilities.list()) {
    if (capability.id === "agent.task.run") continue;
    if (independenceMode &&
        (capability.execution !== "local" || capability.owner !== "project-freedom")) continue;
    if (!capability.permissions.every(permission => permissionSet.has(permission))) continue;
    const tasks = [];
    for (const taskName of capability.tasks) {
      const readiness = await capabilities.check({
        id: capability.id,
        task: taskName,
        context: { grantedPermissions }
      });
      if (readiness.available) tasks.push(taskName);
    }
    if (tasks.length) {
      availableCapabilities.push({
        id: capability.id,
        execution: capability.execution,
        owner: capability.owner,
        description: capability.description,
        tasks,
        permissions: capability.permissions,
        inputHint: capability.inputHint || ""
      });
    }
  }
  if (!availableCapabilities.length) {
    throw new Error("No registered capabilities are currently available with the granted permissions.");
  }

  let memoryMatches = [];
  if (permissionSet.has("memory.notes.read") && memory && typeof memory.search === "function") {
    try {
      memoryMatches = await memory.search(task, { limit: 5, maxKeys: 100, maxChars: 1000 });
    } catch {
      memoryMatches = [];
    }
  }

  const planningPrompt = [
    "You are Project Freedom's bounded task planner.",
    "Choose only capabilities and task names from the supplied available-capability list. Never invent a tool, call a shell, access a network, or request a hosted AI service.",
    "Create the smallest useful plan with at most " + maxSteps + " steps. Use unique lowercase step ids. Use dependsOn for prerequisites.",
    "When a later step needs a value returned by an earlier direct dependency, use an input value shaped as { $from: stepId, path: property.path }. Only reference declared dependencies.",
    "Return only raw JSON with fields goal and steps. Each step has id, capabilityId, task, input (object), and optional dependsOn (array of step ids).",
    "User task: " + task,
    "Available capabilities: " + JSON.stringify(availableCapabilities),
    "Relevant private memory (only permission-matched results): " + JSON.stringify(memoryMatches)
  ].join("\n\n");

  const planResponse = await models.generate({
    task: "text.generate",
    prompt: planningPrompt
  }, {
    preferredExecution: ["local", "user-hosted"],
    allowHosted: false,
    independenceMode,
    maxOutputTokens: 2048,
    temperature: 0.1,
    signal
  });
  const parsed = parsePlanResponse(planResponse?.text);
  const goal = typeof parsed.goal === "string" ? parsed.goal.trim().slice(0, 500) : "";
  if (!goal || !Array.isArray(parsed.steps) || !parsed.steps.length || parsed.steps.length > maxSteps) {
    throw new TypeError("The local planner returned an invalid goal or step count.");
  }

  const allowedById = new Map(availableCapabilities.map(capability => [capability.id, capability]));
  const plan = parsed.steps.map(step => {
    if (!step || typeof step !== "object" || Array.isArray(step) ||
        typeof step.id !== "string" || typeof step.capabilityId !== "string" ||
        typeof step.task !== "string") {
      throw new TypeError("Every planned step must identify a stable id, capability, and task.");
    }
    const capability = allowedById.get(step.capabilityId);
    if (!capability || !capability.tasks.includes(step.task)) {
      throw new Error("The planner selected a capability or task that is not currently available: " + step.capabilityId);
    }
    const input = step.input === undefined ? {} : step.input;
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        new TextEncoder().encode(JSON.stringify(input)).byteLength > MAX_PLAN_INPUT_BYTES) {
      throw new TypeError("Planned capability inputs must be bounded JSON objects.");
    }
    return {
      id: step.id,
      capabilityId: step.capabilityId,
      task: step.task,
      input,
      ...(step.dependsOn === undefined ? {} : { dependsOn: step.dependsOn })
    };
  });

  const execution = await new TaskOrchestrator({
    capabilities,
    maxSteps,
    maxConcurrency: 1
  }).run({
    plan,
    context: { grantedPermissions },
    signal,
    onProgress
  });

  const compactResults = execution.steps.map(step => ({
    id: step.id,
    capabilityId: step.capabilityId,
    status: step.status,
    ...(step.error ? { error: step.error } : {}),
    ...(step.output === undefined ? {} : { output: serializeBounded(step.output, 3000) })
  }));
  let summary = fallbackSummary(execution);
  try {
    const summaryResponse = await models.generate({
      task: "text.generate",
      prompt: [
        "Summarize the actual task execution for the user.",
        "Do not claim a step succeeded unless its status is succeeded. Mention failures or skipped steps plainly.",
        "Goal: " + goal,
        "Execution status: " + execution.status,
        "Step results: " + JSON.stringify(compactResults)
      ].join("\n\n")
    }, {
      preferredExecution: ["local", "user-hosted"],
      allowHosted: false,
      independenceMode,
      maxOutputTokens: 512,
      temperature: 0.1,
      signal
    });
    if (typeof summaryResponse?.text === "string" && summaryResponse.text.trim()) {
      summary = summaryResponse.text.trim().slice(0, 4000);
    }
  } catch {
    // The verified execution result remains usable if summarization fails.
  }

  return {
    goal,
    status: execution.status,
    summary,
    plan,
    execution
  };
}
