/**
 * Platform-neutral task orchestrator.
 *
 * Planning is injected (it may be model-assisted or deterministic); execution
 * is delegated to registered capabilities. This module has no OS, network,
 * provider, database, or UI dependencies.
 */

function validatePlan(plan, maxSteps) {
  if (!Array.isArray(plan) || !plan.length || plan.length > maxSteps) {
    throw new TypeError(`A plan must contain 1–${maxSteps} steps.`);
  }
  const ids = new Set();
  for (const step of plan) {
    if (!step || typeof step !== "object" ||
        typeof step.id !== "string" || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(step.id) ||
        ids.has(step.id)) {
      throw new TypeError("Every plan step requires a unique stable id.");
    }
    if (typeof step.capabilityId !== "string" || !step.capabilityId ||
        typeof step.task !== "string" || !step.task) {
      throw new TypeError(`Plan step ${step.id} requires a capability and task.`);
    }
    if (step.dependsOn !== undefined &&
        (!Array.isArray(step.dependsOn) || step.dependsOn.some(id => typeof id !== "string"))) {
      throw new TypeError(`Plan step ${step.id} has invalid dependencies.`);
    }
    ids.add(step.id);
  }
  for (const step of plan) {
    for (const dependency of step.dependsOn || []) {
      if (dependency === step.id || !ids.has(dependency)) {
        throw new TypeError(`Plan step ${step.id} references an invalid dependency: ${dependency}.`);
      }
    }
  }
  return plan;
}

export class TaskOrchestrator {
  constructor({ capabilities, maxSteps = 8, maxConcurrency = 3 } = {}) {
    if (!capabilities || typeof capabilities.run !== "function") {
      throw new TypeError("TaskOrchestrator requires a capability registry.");
    }
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 32 ||
        !Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 8) {
      throw new TypeError("Orchestrator limits are outside the supported range.");
    }
    this.capabilities = capabilities;
    this.maxSteps = maxSteps;
    this.maxConcurrency = maxConcurrency;
  }

  async run({ plan, context = {}, signal, onProgress } = {}) {
    validatePlan(plan, this.maxSteps);
    const states = new Map(plan.map(step => [step.id, {
      id: step.id,
      capabilityId: step.capabilityId,
      status: "pending"
    }]));
    const outputs = new Map();
    const byId = new Map(plan.map(step => [step.id, step]));
    let finished = 0;

    const report = (stepId, status, detail = {}) => {
      const state = states.get(stepId);
      state.status = status;
      if (detail.error) state.error = String(detail.error).slice(0, 500);
      if (detail.output !== undefined) state.output = detail.output;
      if (typeof onProgress === "function") {
        onProgress({
          completed: finished,
          total: plan.length,
          stepId,
          status,
          ...(detail.progress ? { progress: detail.progress } : {})
        });
      }
    };

    while (finished < plan.length) {
      if (signal?.aborted) {
        const error = new Error("Task orchestration was cancelled.");
        error.name = "AbortError";
        throw error;
      }

      const pending = plan.filter(step => states.get(step.id).status === "pending");
      const ready = pending.filter(step =>
        (step.dependsOn || []).every(id => states.get(id).status === "succeeded")
      );
      const blocked = pending.filter(step =>
        (step.dependsOn || []).some(id => ["failed", "skipped", "cancelled"].includes(states.get(id).status))
      );

      for (const step of blocked) {
        report(step.id, "skipped", { error: "A prerequisite step did not succeed." });
        finished++;
      }

      if (!ready.length) {
        if (finished === plan.length) break;
        if (!blocked.length) throw new Error("Plan contains a dependency cycle.");
        continue;
      }

      const batch = ready.slice(0, this.maxConcurrency);
      await Promise.all(batch.map(async step => {
        report(step.id, "running");
        try {
          const dependencyOutputs = {};
          for (const dependency of step.dependsOn || []) {
            dependencyOutputs[dependency] = outputs.get(dependency);
          }
          const result = await this.capabilities.run({
            id: step.capabilityId,
            task: step.task,
            input: step.input,
            context: { ...context, dependencyOutputs },
            signal,
            onProgress: progress => {
              if (typeof onProgress === "function") {
                onProgress({ completed: finished, total: plan.length, stepId: step.id, status: "running", progress });
              }
            }
          });
          outputs.set(step.id, result.output);
          report(step.id, "succeeded", { output: result.output });
        } catch (error) {
          report(step.id, error?.name === "AbortError" ? "cancelled" : "failed", {
            error: error instanceof Error ? error.message : "Capability execution failed."
          });
        } finally {
          finished++;
        }
      }));
    }

    const steps = plan.map(step => states.get(step.id));
    const failed = steps.some(step => ["failed", "skipped", "cancelled"].includes(step.status));
    return {
      status: failed ? (steps.some(step => step.status === "succeeded") ? "partial" : "failed") : "completed",
      steps
    };
  }
}
