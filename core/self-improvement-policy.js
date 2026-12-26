/**
 * Deterministic gate for Project Freedom self-improvement proposals.
 *
 * This module may assess a proposed change for human review. It never edits,
 * executes, merges, signs, or deploys code. Protected controls stay outside
 * the self-modification path.
 */

const MAX_FILES = 12;
const MAX_CHANGED_LINES = 2000;
const TASK_CATEGORIES = new Set(["coding", "testing", "performance", "reliability", "documentation"]);
const PROTECTED_PATHS = [
  /^scripts\/validate-self-improvement-patch\.js$/,
  /^tests\/self-improvement-patch\.test\.js$/,
  /^\.github\//,
  /^backend\//,
  /^(?:app\.js|firebase-config\.js|capabilities\.json|sw\.js|model-worker\.js)$/,
  /^ios\/(?:project\.yml|Package\.swift|App\/(?:ProjectFreedomApp|ActionApprovalsView|ProjectFreedomIntents|LocalModelSession|LocalModelsView|LocalMediaView)\.swift|App\/ProjectFreedom\.entitlements|Sources\/FreedomCore\/(?:FirebaseAuthentication|FreedomAPIClient|FreedomAPIConfiguration|FreedomAccessMode|LocalConversationStore|MemoryStore|DevicePairing|DesktopPairingClient|LocalModelVault|FreedomLocalModelMemoryBudget|FreedomLocalLlamaEngine|FreedomLlamaTransformer|FreedomMetalTensorExecutor|GGUFInspector|GGUFTensorDecoder|PocketPalClient)\.swift)$/i,
  /^core\/(?:permissions|security|self-improvement-policy)(?:\.js)?(?:\/|$)/,
  /^core\/(?:browser-capabilities|capability-registry|desktop-trust-session|development-cycle|legacy-memory|memory-store|model-lifecycle|model-runtime|node-file-memory-adapter|session-epoch|task-orchestrator|agent-loop|verified-module)(?:\.js)?(?:\/|$)/,
  /^desktop\/(?:agent-loop|certificate-manager)(?:\.test)?\.js$/,
  /^desktop\/(?:development-learning-store|docker-sandbox-adapter|freedom-runtime|model-development-stages|owned-gguf-model-adapter|owned-gguf-model-config|pairing-device-store|pairing-manager|patch-workspace|project-inspector|runtime|sandboxed-test-runner|start|windows-sandbox)(?:\.test)?\.js$/,
  /^desktop\/windows\//,
  /^tests\/(?:development-cycle|self-improvement-policy)\.test\.js$/,
  /(?:^|\/)(?:secrets?|credentials?|signing|certificates?)(?:[._-][^/]+|\/|$)/i,
  /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/
];

function matchesProtectedPath(pattern, value) {
  const flags = pattern.flags.includes("i") ? pattern.flags : pattern.flags + "i";
  return new RegExp(pattern.source, flags).test(value);
}

function safeRelativePath(value) {
  if (typeof value !== "string" || !value.trim() || value.startsWith("/") ||
      value.includes("\\") || value.includes("\0") || /[\u0000-\u001f]/.test(value)) return false;
  return value.split("/").every(part =>
    part && part !== "." && part !== ".." && !part.startsWith("-") &&
    !part.includes(":") && !/[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)
  );
}

function utf8Length(value) {
  return new TextEncoder().encode(value).length;
}

function finiteScore(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Returns a review decision only. "eligibleForReview" is not authorization
 * to apply a patch or perform a consequential action.
 */
export function evaluateImprovementProposal(proposal = {}) {
  const reject = reason => ({
    eligibleForReview: false,
    applyAuthorized: false,
    reason
  });

  if (typeof proposal.objective !== "string" || proposal.objective.trim().length < 12) {
    return reject("A specific improvement objective is required.");
  }
  if (typeof proposal.evidence !== "string" || proposal.evidence.trim().length < 20) {
    return reject("Reproducible evidence for the problem is required.");
  }
  if (!TASK_CATEGORIES.has(proposal.taskCategory)) {
    return reject("A supported development task category is required.");
  }
  if (typeof proposal.patchSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(proposal.patchSha256)) {
    return reject("A SHA-256 fingerprint of the proposed patch is required.");
  }
  if (!Array.isArray(proposal.changedFiles) || proposal.changedFiles.length < 1 ||
      proposal.changedFiles.length > MAX_FILES) {
    return reject(`A proposal must change between 1 and ${MAX_FILES} files.`);
  }

  let changedLines = 0;
  for (const file of proposal.changedFiles) {
    if (!file || !safeRelativePath(file.path)) {
      return reject("Every changed file must use a safe repository-relative path.");
    }
    if (PROTECTED_PATHS.some(pattern => matchesProtectedPath(pattern, file.path))) {
      return reject(`Protected project control cannot be self-modified: ${file.path}`);
    }
    if (!Number.isInteger(file.additions) || file.additions < 0 ||
        !Number.isInteger(file.deletions) || file.deletions < 0) {
      return reject("Changed-file line counts must be non-negative integers.");
    }
    changedLines += file.additions + file.deletions;
  }
  if (changedLines > MAX_CHANGED_LINES) {
    return reject(`The proposal exceeds the ${MAX_CHANGED_LINES}-line review limit.`);
  }

  if (!Array.isArray(proposal.reviewChanges) ||
      proposal.reviewChanges.length !== proposal.changedFiles.length) {
    return reject("A complete before/after review diff is required for every changed file.");
  }
  let reviewBytes = 0;
  for (let index = 0; index < proposal.reviewChanges.length; index += 1) {
    const change = proposal.reviewChanges[index];
    const file = proposal.changedFiles[index];
    if (!change || change.path !== file.path ||
        (change.before !== null && typeof change.before !== "string") ||
        (change.after !== null && typeof change.after !== "string") ||
        (file.created === true ? change.before !== null : change.before === null) ||
        (file.deleted === true ? change.after !== null : change.after === null)) {
      return reject("Review diffs must align with each changed file and include its complete before/after content.");
    }
    const bytes = (change.before === null ? 0 : utf8Length(change.before)) +
      (change.after === null ? 0 : utf8Length(change.after));
    if (bytes > 131072 || reviewBytes > 524288 - bytes) {
      return reject("The complete review diff exceeds the bounded review payload limit.");
    }
    reviewBytes += bytes;
  }

  if (!Array.isArray(proposal.tests) || proposal.tests.length < 1 ||
      proposal.tests.some(test => !test || typeof test.name !== "string" ||
        !test.name.trim() || test.status !== "passed")) {
    return reject("Every required verification test must have a recorded passing result.");
  }

  const metrics = proposal.metrics;
  const benchmarkPassed = metrics?.kind === "benchmark" &&
    finiteScore(metrics.baseline) && finiteScore(metrics.candidate) &&
    metrics.candidate >= metrics.baseline;
  const verificationPassed = metrics?.kind === "verification" &&
    metrics.baselinePassed === true && metrics.candidatePassed === true;
  if (metrics?.kind === "benchmark" && finiteScore(metrics.baseline) &&
      finiteScore(metrics.candidate) && metrics.candidate < metrics.baseline) {
    return reject("Candidate benchmark regressed against baseline.");
  }
  if (!benchmarkPassed && !verificationPassed) {
    return reject("A valid non-regression verification or a benchmark no worse than baseline is required.");
  }

  return {
    eligibleForReview: true,
    applyAuthorized: false,
    reason: "Evidence and verification gates passed; the proposal still requires independent review and explicit authorization before application.",
    summary: {
      changedFiles: proposal.changedFiles.length,
      changedLines,
      passingTests: proposal.tests.length,
      taskCategory: proposal.taskCategory,
      patchSha256: proposal.patchSha256.toLowerCase(),
      measurementKind: metrics.kind,
      baselineMetric: benchmarkPassed ? metrics.baseline : null,
      candidateMetric: benchmarkPassed ? metrics.candidate : null
    }
  };
}
