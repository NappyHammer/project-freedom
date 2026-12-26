import { evaluateImprovementProposal } from "./self-improvement-policy.js";

const STAGES = ["inspect", "diagnose", "propose", "verify", "measure"];

/**
 * Runs one bounded development-improvement cycle.
 *
 * Stage implementations are injected by the owning runtime. This controller
 * does not execute generated code, write repository files, authorize changes,
 * merge pull requests, or deploy. Its only successful terminal state is a
 * reviewable proposal backed by verification and baseline measurements.
 */
export async function runDevelopmentCycle({ task, stages, signal } = {}) {
  if (typeof task !== "string" || task.trim().length < 8) {
    throw new TypeError("A concrete development task is required.");
  }
  if (!stages || typeof stages !== "object") {
    throw new TypeError("Development-cycle stage adapters are required.");
  }
  for (const name of STAGES) {
    if (typeof stages[name] !== "function") {
      throw new TypeError(`Missing development-cycle stage: ${name}`);
    }
  }

  const audit = [];
  const outputs = {};
  const record = (stage, status, detail) => {
    audit.push({ stage, status, detail });
  };

  const cancelled = stage => {
    record(stage, "cancelled", "The development cycle was cancelled; no proposal was returned.");
    return {
      status: "cancelled",
      stage,
      reason: "Development cycle was cancelled.",
      applyAuthorized: false,
      audit
    };
  };

  for (const stage of STAGES) {
    if (signal?.aborted) return cancelled(stage);
    let result;
    try {
      const context = { task, signal, audit: audit.map(entry => ({ ...entry })), ...outputs };
      result = await stages[stage](context);
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError") return cancelled(stage);
      record(stage, "failed", "Stage adapter threw an error; sensitive error details were not retained.");
      return { status: "blocked", stage, reason: "A development-cycle stage failed.", audit };
    }

    if (signal?.aborted) return cancelled(stage);
    if (!result || result.ok !== true) {
      record(stage, "blocked", typeof result?.reason === "string"
        ? result.reason.slice(0, 240)
        : "Stage did not return an explicit successful result.");
      return { status: "blocked", stage, reason: "A required stage did not pass.", audit };
    }
    outputs[stage] = result;
    record(stage, "passed", "Stage completed.");
  }

  const candidate = outputs.propose.proposal;
  const inspection = outputs.inspect;
  const verification = outputs.verify;
  const measurement = outputs.measure;
  const decision = evaluateImprovementProposal({
    objective: candidate?.objective || outputs.diagnose.objective,
    evidence: inspection.evidence,
    taskCategory: candidate?.taskCategory,
    patchSha256: candidate?.patchSha256,
    changedFiles: candidate?.changedFiles,
    tests: verification.tests,
    metrics: measurement.metrics
  });

  if (!decision.eligibleForReview) {
    record("policy", "rejected", decision.reason);
    return {
      status: "blocked",
      stage: "policy",
      reason: decision.reason,
      audit
    };
  }

  record("policy", "passed", "Proposal is eligible for independent review; application remains unauthorized.");
  return {
    status: "reviewable",
    applyAuthorized: false,
    proposal: {
      objective: candidate.objective || outputs.diagnose.objective,
      rationale: outputs.diagnose.rationale || "",
      taskCategory: candidate.taskCategory,
      patchSha256: candidate.patchSha256.toLowerCase(),
      evidence: inspection.evidence,
      changedFiles: candidate.changedFiles,
      tests: verification.tests,
      metrics: measurement.metrics
    },
    decision,
    audit
  };
}
