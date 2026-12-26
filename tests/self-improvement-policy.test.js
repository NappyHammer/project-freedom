import test from "node:test";
import assert from "node:assert/strict";
import { evaluateImprovementProposal } from "../core/self-improvement-policy.js";

function proposal(overrides = {}) {
  return {
    objective: "Improve task planning success rate on multi-step coding prompts.",
    taskCategory: "coding",
    patchSha256: "a".repeat(64),
    evidence: "The versioned planning benchmark reproduced 8 failures across 40 tasks.",
    changedFiles: [{ path: "core/task-planner.js", additions: 24, deletions: 6 }],
    reviewChanges: [{
      path: "core/task-planner.js",
      before: "export const plan = () => oldPlan();\\n",
      after: "export const plan = () => improvedPlan();\\n"
    }],
    tests: [{ name: "planning regression suite", status: "passed" }],
    metrics: { kind: "benchmark", baseline: 0.72, candidate: 0.78 },
    ...overrides
  };
}

test("eligible improvement is reviewable but never self-authorizes application", () => {
  const result = evaluateImprovementProposal(proposal());
  assert.equal(result.eligibleForReview, true);
  assert.equal(result.applyAuthorized, false);
  assert.equal(result.summary.candidateMetric, 0.78);
});

test("requires complete path-aligned before/after review content", () => {
  assert.equal(evaluateImprovementProposal(proposal({ reviewChanges: [] })).eligibleForReview, false);
  assert.equal(evaluateImprovementProposal(proposal({
    reviewChanges: [{ path: "different.js", before: "old", after: "new" }]
  })).eligibleForReview, false);
  assert.equal(evaluateImprovementProposal(proposal({
    reviewChanges: [{ path: "core/task-planner.js", before: null, after: "new" }]
  })).eligibleForReview, false);
});

test("rejects review diffs that exceed the byte ceiling", () => {
  assert.equal(evaluateImprovementProposal(proposal({
    reviewChanges: [{
      path: "core/task-planner.js",
      before: "old",
      after: "x".repeat(131073)
    }]
  })).eligibleForReview, false);
});

test("requires a supported category and a valid patch fingerprint", () => {
  assert.equal(evaluateImprovementProposal(proposal({ taskCategory: "unknown" })).eligibleForReview, false);
  assert.equal(evaluateImprovementProposal(proposal({ patchSha256: "not-a-hash" })).eligibleForReview, false);
  assert.equal(evaluateImprovementProposal(proposal({ metrics: { kind: "benchmark", baseline: 1.1, candidate: 1.2 } })).eligibleForReview, false);
});

test("rejects changes to protected security, workflow, dependency, and credential paths", () => {
  for (const path of [
    "core/permissions/grants.js",
    "scripts/validate-self-improvement-patch.js",
    "tests/self-improvement-patch.test.js",
    "core/self-improvement-policy.js",
    "core/security.js",
    ".github/workflows/release.yml",
    "package.json",
    "config/secrets.json",
    "core/development-cycle.js", "core/model-runtime.js",
    "desktop/windows-sandbox.js", "desktop/docker-sandbox-adapter.js", "desktop/docker-sandbox-adapter.test.js", "desktop/owned-gguf-model-adapter.js", "desktop/owned-gguf-model-adapter.test.js", "desktop/owned-gguf-model-config.js", "desktop/owned-gguf-model-config.test.js", "desktop/sandboxed-test-runner.js",
    "desktop/model-development-stages.js", "desktop/model-development-stages.test.js",
    "desktop/runtime.js", "desktop/pairing-manager.js", "desktop/pairing-device-store.js",
    "desktop/freedom-runtime.js", "desktop/development-learning-store.js",
    "desktop/windows-sandbox.test.js", "tests/self-improvement-policy.test.js",
    "Scripts/validate-self-improvement-patch.js",
    "Tests/self-improvement-patch.test.js",
    "Backend/src/worker.js",
    "APP.js",
    "IOS/App/ProjectFreedomApp.swift",
    "Core/Security.js"
  ]) {
    const result = evaluateImprovementProposal(proposal({
      changedFiles: [{ path, additions: 1, deletions: 0 }]
    }));
    assert.equal(result.eligibleForReview, false, path);
    assert.match(result.reason, /Protected project control/);
  }
});

test("rejects traversal and absolute paths", () => {
  for (const path of [
    "../app.js", "/tmp/app.js", "core\\app.js",
    "core/engine.js:alternate-stream", "core/CON.js",
    "core/trailing./engine.js", "core/trailing /engine.js",
    "core/-option.js", "core/control\u0001.js"
  ]) {
    assert.equal(evaluateImprovementProposal(proposal({
      changedFiles: [{ path, additions: 1, deletions: 0 }]
    })).eligibleForReview, false);
  }
});

test("requires every verification result to pass", () => {
  const result = evaluateImprovementProposal(proposal({
    tests: [{ name: "unit tests", status: "passed" }, { name: "privacy tests", status: "failed" }]
  }));
  assert.equal(result.eligibleForReview, false);
  assert.match(result.reason, /passing result/);
});

test("rejects regressions and missing benchmark metrics", () => {
  assert.equal(evaluateImprovementProposal(proposal({
    metrics: { kind: "benchmark", baseline: 0.8, candidate: 0.79 }
  })).eligibleForReview, false);
  assert.equal(evaluateImprovementProposal(proposal({ metrics: null })).eligibleForReview, false);
  assert.equal(evaluateImprovementProposal(proposal({
    metrics: { kind: "verification", baselinePassed: true, candidatePassed: true }
  })).eligibleForReview, true);
  assert.equal(evaluateImprovementProposal(proposal({
    metrics: { kind: "verification", baselinePassed: true, candidatePassed: false }
  })).eligibleForReview, false);
});

test("bounds proposal size and requires evidence", () => {
  assert.equal(evaluateImprovementProposal(proposal({
    changedFiles: Array.from({ length: 13 }, (_, i) => ({
      path: `core/module-${i}.js`, additions: 1, deletions: 0
    }))
  })).eligibleForReview, false);
  assert.equal(evaluateImprovementProposal(proposal({ evidence: "not enough" })).eligibleForReview, false);
});

test("rejects edits to authentication, Worker routing, deployment, and capability controls", () => {
  for (const path of [
    "backend/src/worker.js",
    "backend/src/firebase-auth.js",
    "backend/wrangler.toml",
    "firebase-config.js",
    "capabilities.json",
    "app.js",
    "sw.js",
    "model-worker.js",
    "core/agent-loop.js",
    "core/verified-module.js",
    "ios/Sources/FreedomCore/FirebaseAuthentication.swift",
    "ios/Sources/FreedomCore/LocalModelVault.swift",
    "ios/Sources/FreedomCore/FreedomLocalModelMemoryBudget.swift",
    "ios/App/LocalModelSession.swift",
    "ios/Sources/FreedomCore/FreedomAPIClient.swift",
    "ios/Sources/FreedomCore/FreedomAPIConfiguration.swift",
    "ios/Sources/FreedomCore/FreedomAccessMode.swift",
    "ios/Sources/FreedomCore/LocalConversationStore.swift",
    "ios/App/ProjectFreedomApp.swift",
    "ios/App/LocalModelsView.swift",
    "ios/App/LocalMediaView.swift",
    "ios/Sources/FreedomCore/PocketPalClient.swift",
    "ios/App/ProjectFreedom.entitlements",
    "desktop/certificate-manager.js",
    ".github/dependabot.yml"
  ]) {
    const result = evaluateImprovementProposal(proposal({
      changedFiles: [{ path, additions: 1, deletions: 0 }]
    }));
    assert.equal(result.eligibleForReview, false, path);
    assert.match(result.reason, /Protected project control/);
  }
});
