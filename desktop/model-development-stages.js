import path from "node:path";
import { inspectProject } from "./project-inspector.js";
import { createIsolatedPatchWorkspace } from "./patch-workspace.js";
import { runWorkspaceVerification } from "./sandboxed-test-runner.js";

const CATEGORIES = new Set(["coding", "testing", "performance", "reliability", "documentation"]);
const EXTENSIONS = new Set([".js", ".swift"]);
function isTestFile(value) {
  return value.split("/").some(part => ["test", "tests", "__tests__", "spec"].includes(part)) ||
    value.endsWith(".test.js") || value.endsWith(".spec.js");
}
function throwIfCancelled(signal) {
  if (!signal?.aborted) return;
  const error = new Error("Development cycle was cancelled.");
  error.name = "AbortError";
  throw error;
}
function parseObject(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 262144) throw new TypeError(label + " output is invalid.");
  const result = JSON.parse(value.trim());
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new TypeError(label + " must be a JSON object.");
  return result;
}
function redact(value) {
  return value
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]")
    .replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g, "[REDACTED TOKEN]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}/gi, "Bearer [REDACTED]")
    .replace(/:\/\/[^:/@\s]+:[^/@\s]+@/g, "://[REDACTED]@")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|password|passwd|secret|token|authorization|private[_-]?key|cookie|set-cookie)\s*[:=]\s*["'])[^"'\r\n]{4,}(["'])/gi, "$1[REDACTED]$2")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|password|passwd|secret|token|authorization|private[_-]?key|cookie|set-cookie)\s*[:=]\s*)(?!["'])([^\s,;}\]]{6,})/gi, "$1[REDACTED]");
}

export function createModelDevelopmentStages({ models, projectDirectory, sandbox, independenceMode = false } = {}) {
  if (!models || typeof models.generate !== "function" || typeof models.resolve !== "function") throw new TypeError("A model runtime registry is required.");
  if (typeof projectDirectory !== "string" || !projectDirectory.trim()) throw new TypeError("An explicit project directory is required.");
  let session = null;

  async function close() {
    const current = session;
    session = null;
    if (current) await current.workspace.close();
  }
  async function generate(prompt, signal, label) {
    throwIfCancelled(signal);
    const result = await models.generate(
      { task: "text.generate", prompt },
      { preferredExecution: ["local", "user-hosted"], independenceMode, maxOutputTokens: 1024, signal }
    );
    throwIfCancelled(signal);
    return parseObject(result?.text, label);
  }

  return Object.freeze({
    async checkAvailability() {
      if (!sandbox || !["container", "os-sandbox"].includes(sandbox.isolation) || typeof sandbox.run !== "function") {
        return { available: false, reason: "An OS-level verification sandbox is required." };
      }
      if (typeof sandbox.checkAvailability === "function") {
        const ready = await sandbox.checkAvailability();
        if (ready !== true && ready?.available !== true) return { available: false, reason: ready?.reason || "Sandbox unavailable." };
      }
      const model = await models.resolve({ task: "text.generate", preferredExecution: ["local", "user-hosted"], independenceMode });
      return model.available ? { available: true, reason: "Local model and sandbox are ready." } : { available: false, reason: model.reason };
    },

    async inspect({ task, signal } = {}) {
      throwIfCancelled(signal);
      if (session) return { ok: false, reason: "A development workspace is already active." };
      const inventory = await inspectProject(projectDirectory);
      throwIfCancelled(signal);
      const workspace = await createIsolatedPatchWorkspace(projectDirectory);
      try {
        throwIfCancelled(signal);
        const wantsSwift = /\b(?:swift|ios|iphone|native|mistral|llama|gguf|metal|quantization)\b/i.test(String(task || ""));
        let profile;
        let verificationFiles = [];
        let sourceExtension;
        if (wantsSwift) {
          try {
            await workspace.readFile("ios/Package.swift");
          } catch {
            await workspace.close();
            return { ok: false, reason: "Swift development requires an immutable ios/Package.swift manifest." };
          }
          const swiftSources = inventory.files.filter(file =>
            file.extension === ".swift" && !isTestFile(file.path)
          );
          let readableSwiftSources = 0;
          for (const file of swiftSources) {
            throwIfCancelled(signal);
            try { await workspace.readFile(file.path); readableSwiftSources += 1; } catch {}
            if (readableSwiftSources >= 80) break;
          }
          if (!readableSwiftSources) {
            await workspace.close();
            return { ok: false, reason: "No readable Swift source files are available for the requested native task." };
          }
          profile = "swift-test";
          sourceExtension = ".swift";
        } else {
          const candidates = inventory.files.filter(file => file.extension === ".js" && isTestFile(file.path));
          const tests = [];
          for (const file of candidates) {
            throwIfCancelled(signal);
            try { await workspace.readFile(file.path); tests.push(file.path); } catch {}
            if (tests.length >= 80) break;
          }
          profile = "node-test";
          verificationFiles = tests;
          if (!tests.length) {
            profile = "node-check";
            for (const file of inventory.files.filter(item => item.extension === ".js" && !isTestFile(item.path))) {
              throwIfCancelled(signal);
              try { await workspace.readFile(file.path); verificationFiles = [file.path]; break; } catch {}
            }
            if (!verificationFiles.length) {
              await workspace.close();
              return { ok: false, reason: "No readable JavaScript source or tests are available." };
            }
          }
          sourceExtension = ".js";
        }
        const baseline = await runWorkspaceVerification({
          workspace, sandbox, profile,
          files: profile === "swift-test" ? [] : verificationFiles,
          timeoutMs: 120000, signal
        });
        if (!baseline.ok) {
          await workspace.close();
          const reason = profile === "swift-test" && baseline.status === "unavailable"
            ? "A pinned offline Swift sandbox image is required for native verification."
            : "Baseline verification failed; no patch will be proposed.";
          return { ok: false, reason };
        }
        const sourceExcerpts = [];
        for (const file of inventory.files.filter(item => item.extension === sourceExtension && !isTestFile(item.path) && item.bytes <= 131072)) {
          throwIfCancelled(signal);
          if (sourceExcerpts.length >= 4) break;
          try {
            const source = await workspace.readFile(file.path);
            sourceExcerpts.push({ path: file.path, content: redact(source.slice(0, 1500)) });
          } catch {}
        }
        if (!sourceExcerpts.length) {
          await workspace.close();
          return { ok: false, reason: "No readable source files are available for diagnosis." };
        }
        session = { workspace, profile, verificationFiles, sourceExtension };
        return {
          ok: true,
          workspaceId: workspace.id,
          evidence: profile === "swift-test"
            ? "Baseline Swift package verification passed in the offline sandbox."
            : "Baseline " + profile + " verification passed for " + verificationFiles.length + " file(s).",
          inventorySummary: inventory.summary,
          packageScriptNames: Object.keys(inventory.packageScripts || {}),
          sourceExcerpts
        };
      } catch (error) {
        await workspace.close().catch(() => {});
        throw error;
      }
    },

    async diagnose({ task, inspect, signal } = {}) {
      throwIfCancelled(signal);
      if (!session || inspect?.workspaceId !== session.workspace.id) return { ok: false, reason: "Workspace is no longer active." };
      const prompt = [
        "Diagnose one narrow, testable improvement.",
        "Do not request tools, network access, dependencies, credentials, or changes to security controls.",
        "Existing test files are immutable; a new regression test may be added.",
        "Return raw JSON with objective, rationale, and taskCategory. Categories: coding, testing, performance, reliability, documentation.",
        "User task: " + String(task || "").slice(0, 2000),
        "Inventory: " + JSON.stringify(inspect.inventorySummary),
        "Package script names: " + JSON.stringify(inspect.packageScriptNames),
        "Baseline evidence: " + inspect.evidence,
        "Source excerpts: " + JSON.stringify(inspect.sourceExcerpts)
      ].join("\n\n");
      const data = await generate(prompt, signal, "Diagnosis");
      const objective = typeof data.objective === "string" ? data.objective.trim().slice(0, 200) : "";
      const rationale = typeof data.rationale === "string" ? data.rationale.trim().slice(0, 1000) : "";
      if (objective.length < 12 || rationale.length < 20 || !CATEGORIES.has(data.taskCategory)) {
        return { ok: false, reason: "The model returned an incomplete diagnosis or unsupported category." };
      }
      return { ok: true, objective, rationale, taskCategory: data.taskCategory };
    },

    async propose({ task, inspect, diagnose, signal } = {}) {
      throwIfCancelled(signal);
      if (!session || inspect?.workspaceId !== session.workspace.id) return { ok: false, reason: "Workspace is no longer active." };
      const prompt = [
        "Propose the smallest complete patch for the diagnosis.",
        "Return raw JSON with a changes array. Each change must contain a relative path and complete new file content.",
        "Return 1-12 changes. Allowed extensions: " + (session.profile === "swift-test" ? ".swift and .md only." : ".js and .md only."),
        "Do not modify existing tests. Add new regression tests instead. Do not edit security, permissions, workflows, dependencies, sandbox, or learning-store controls.",
        "Do not add dependencies, execute commands, access the network, or include credentials.",
        "User task: " + String(task || "").slice(0, 2000),
        "Diagnosis: " + JSON.stringify(diagnose),
        "Source excerpts: " + JSON.stringify(inspect.sourceExcerpts)
      ].join("\n\n");
      const data = await generate(prompt, signal, "Patch proposal");
      if (!Array.isArray(data.changes) || data.changes.length < 1 || data.changes.length > 12) return { ok: false, reason: "The model must return between 1 and 12 file changes." };
      for (const change of data.changes) {
        throwIfCancelled(signal);
        if (!change || typeof change.path !== "string" || typeof change.content !== "string" ||
            !(session.profile === "swift-test" ? [".swift", ".md"] : [".js", ".md"]).includes(path.extname(change.path).toLowerCase()) ||
            change.path.split("/").some(part => !part || part.startsWith("-"))) {
          return { ok: false, reason: "The model returned an invalid file change." };
        }
        await session.workspace.writeFile(change.path, change.content);
      }
      const changedFiles = await session.workspace.listChanges();
      if (!changedFiles.length) return { ok: false, reason: "The proposed patch produced no changes." };
      let rawReviewChanges;
      try {
        rawReviewChanges = await session.workspace.getReviewChanges();
      } catch (error) {
        if (error instanceof Error &&
            error.message === "The complete review diff exceeds the bounded review payload limit.") {
          return { ok: false, reason: "The proposed patch is too large to safely present for review." };
        }
        throw error;
      }
      const reviewChanges = [];
      for (const change of rawReviewChanges) {
        throwIfCancelled(signal);
        if (change.after !== null && redact(change.after) !== change.after) {
          return { ok: false, reason: "The proposed patch contains credential-like content and cannot be safely exposed for review." };
        }
        reviewChanges.push({
          ...change,
          before: change.before === null ? null : redact(change.before),
          after: change.after === null ? null : redact(change.after)
        });
      }
      return { ok: true, proposal: {
        objective: diagnose.objective,
        taskCategory: diagnose.taskCategory,
        patchSha256: await session.workspace.patchFingerprint(),
        changedFiles,
        reviewChanges
      }};
    },

    async verify({ inspect, sandbox: activeSandbox, signal } = {}) {
      throwIfCancelled(signal);
      if (!session || inspect?.workspaceId !== session.workspace.id) return { ok: false, reason: "Workspace is no longer active." };
      const changes = await session.workspace.listChanges();
      const runner = activeSandbox || sandbox;
      const tests = [];
      if (session.profile === "swift-test") {
        const result = await runWorkspaceVerification({
          workspace: session.workspace, sandbox: runner, profile: "swift-test",
          files: [], timeoutMs: 180000, signal
        });
        if (!result.ok) return { ok: false, reason: "Candidate Swift package tests failed in the offline OS sandbox." };
        tests.push({ name: "Swift package test suite", status: "passed" });
      } else {
        const newTests = changes.filter(change => isTestFile(change.path)).map(change => change.path);
        if (session.profile === "node-test" || newTests.length) {
          const files = [...new Set([...(session.profile === "node-test" ? session.verificationFiles : []), ...newTests])].slice(0, 100);
          const result = await runWorkspaceVerification({ workspace: session.workspace, sandbox: runner, profile: "node-test", files, timeoutMs: 180000, signal });
          if (!result.ok) return { ok: false, reason: "Candidate Node tests failed in the OS sandbox." };
          tests.push({ name: "Node test suite (" + files.length + " files)", status: "passed" });
        }
        if (session.profile === "node-check") {
          const changed = changes.filter(change => path.extname(change.path).toLowerCase() === ".js" && !isTestFile(change.path)).map(change => change.path);
          const files = [...new Set(changed.length ? changed : session.verificationFiles)];
          for (const file of files) {
            throwIfCancelled(signal);
            const result = await runWorkspaceVerification({ workspace: session.workspace, sandbox: runner, profile: "node-check", files: [file], timeoutMs: 60000, signal });
            if (!result.ok) return { ok: false, reason: "Candidate JavaScript syntax verification failed in the OS sandbox." };
          }
          tests.push({ name: "Node syntax checks (" + files.length + " files)", status: "passed" });
        }
      }
      return tests.length
        ? { ok: true, tests, evidence: "Candidate verification passed; existing tests remained unchanged." }
        : { ok: false, reason: "No candidate verification checks were available." };
    },

    async measure({ inspect, diagnose, taskCategory, verify, signal } = {}) {
      throwIfCancelled(signal);
      if (!session || inspect?.workspaceId !== session.workspace.id || verify?.ok !== true) {
        return { ok: false, reason: "Passing candidate verification is required." };
      }
      if (taskCategory === "performance" || diagnose?.taskCategory === "performance") {
        return {
          ok: false,
          reason: "Performance proposals require a reproducible benchmark adapter; passing tests alone cannot establish a performance improvement."
        };
      }
      return {
        ok: true,
        metrics: { kind: "verification", baselinePassed: true, candidatePassed: true },
        evidence: "Baseline and candidate verification both passed. This is a non-regression check, not a performance claim."
      };
    },

    async cleanup() {
      const current = session;
      session = null;
      if (current) await current.workspace.close();
    }
  });
}
