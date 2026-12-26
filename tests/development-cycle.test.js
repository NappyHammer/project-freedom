import test from "node:test";
import assert from "node:assert/strict";
import { runDevelopmentCycle } from "../core/development-cycle.js";

function adapters(overrides = {}) {
  const calls = [];
  const stages = {
    inspect: async () => { calls.push("inspect"); return { ok: true, evidence: "Baseline benchmark reproduced 4 planning failures across 20 tasks.", baseline: 0.7 }; },
    diagnose: async () => { calls.push("diagnose"); return { ok: true, objective: "Improve multi-step planning reliability.", rationale: "Failures cluster around dependency ordering." }; },
    propose: async () => { calls.push("propose"); return { ok: true, proposal: {
      objective: "Improve multi-step planning reliability.",
      taskCategory: "reliability",
      patchSha256: "b".repeat(64),
      changedFiles: [{ path: "core/planner.js", additions: 12, deletions: 3 }],
      reviewChanges: [{
        path: "core/planner.js", before: "old plan\\n", after: "new plan\\n"
      }]
    } }; },
    verify: async () => { calls.push("verify"); return { ok: true, tests: [{ name: "planner regression suite", status: "passed" }] }; },
    measure: async () => { calls.push("measure"); return { ok: true, metrics: { kind: "benchmark", baseline: 0.7, candidate: 0.8 } }; },
    ...overrides
  };
  return { stages, calls };
}

test("runs the complete cycle and produces a review-only proposal", async () => {
  const { stages, calls } = adapters();
  const result = await runDevelopmentCycle({
    task: "Improve multi-step planning reliability",
    taskCategory: "reliability",
    stages
  });
  assert.equal(result.status, "reviewable");
  assert.equal(result.applyAuthorized, false);
  assert.equal(result.proposal.taskCategory, "reliability");
  assert.equal(result.proposal.patchSha256, "b".repeat(64));
  assert.deepEqual(result.proposal.reviewChanges, [{
    path: "core/planner.js", before: "old plan\\n", after: "new plan\\n"
  }]);
  assert.deepEqual(calls, ["inspect", "diagnose", "propose", "verify", "measure"]);
  assert.equal(result.audit.length, 6);
});

test("stops immediately when a stage does not pass", async () => {
  const { stages, calls } = adapters({
    verify: async () => { calls.push("verify"); return { ok: false, reason: "Regression test failed." }; }
  });
  const result = await runDevelopmentCycle({ task: "Improve multi-step planning reliability", stages });
  assert.equal(result.status, "blocked");
  assert.equal(result.stage, "verify");
  assert.equal(result.learningContext.taskCategory, "reliability");
  assert.equal(result.learningContext.patchSha256, "b".repeat(64));
  assert.equal(result.learningContext.testsPassed, null);
  assert.equal(result.learningContext.testsFailed, null);
  assert.deepEqual(calls, ["inspect", "diagnose", "propose", "verify"]);
});

test("blocks a measured regression", async () => {
  const { stages } = adapters({
    measure: async () => ({ ok: true, metrics: { kind: "benchmark", baseline: 0.8, candidate: 0.7 } })
  });
  const result = await runDevelopmentCycle({ task: "Improve multi-step planning reliability", stages });
  assert.equal(result.status, "blocked");
  assert.equal(result.stage, "policy");
  assert.equal(result.audit.at(-1).status, "rejected");
  assert.equal(result.learningContext.patchSha256, "b".repeat(64));
  assert.equal(result.learningContext.baselineScore, 0.8);
  assert.equal(result.learningContext.candidateScore, 0.7);
});

test("does not preserve adapter-supplied failure details in audit", async () => {
  const { stages } = adapters({
    verify: async () => ({ ok: false, reason: "private token must not enter audit" })
  });
  const result = await runDevelopmentCycle({ task: "Improve multi-step planning reliability", stages });
  assert.equal(result.status, "blocked");
  assert.equal(JSON.stringify(result.audit).includes("private token"), false);
});
test("does not preserve exception details from stage adapters", async () => {
  const { stages } = adapters({
    propose: async () => { throw new Error("private token must not enter audit"); }
  });
  const result = await runDevelopmentCycle({ task: "Improve multi-step planning reliability", stages });
  assert.equal(result.status, "blocked");
  assert.equal(JSON.stringify(result.audit).includes("private token"), false);
});

test("requires all five stage adapters and a concrete task", async () => {
  await assert.rejects(runDevelopmentCycle({ task: "short", stages: {} }), /concrete development task/);
  await assert.rejects(runDevelopmentCycle({ task: "Improve planning reliability", stages: {} }), /Missing development-cycle stage/);
});

test("propagates cancellation through the cycle and stops before later stages", async () => {
  const controller = new AbortController();
  const { stages, calls } = adapters({
    diagnose: async ({ signal }) => {
      calls.push("diagnose");
      assert.equal(signal, controller.signal);
      controller.abort();
      return {
        ok: true,
        objective: "Improve multi-step planning reliability.",
        rationale: "Cancellation is requested while diagnosis is running."
      };
    }
  });
  const result = await runDevelopmentCycle({
    task: "Improve multi-step planning reliability",
    stages,
    signal: controller.signal
  });
  assert.equal(result.status, "cancelled");
  assert.equal(result.stage, "diagnose");
  assert.equal(result.applyAuthorized, false);
  assert.deepEqual(calls, ["inspect", "diagnose"]);
});
