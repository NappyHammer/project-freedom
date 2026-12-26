import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runDevelopmentCycle } from "../core/development-cycle.js";
import { createModelDevelopmentStages } from "./model-development-stages.js";

async function createProject(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-model-cycle-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.mkdir(path.join(root, "tests"), { recursive: true });
  await fs.writeFile(path.join(root, "src", "app.js"), "export const answer = 1;\n");
  await fs.writeFile(path.join(root, "tests", "app.test.js"), "import test from 'node:test';\ntest('baseline', () => {});\n");
  return root;
}

function sandbox() {
  return {
    isolation: "os-sandbox",
    async checkAvailability() { return { available: true }; },
    async run(request) {
      assert.equal(request.networkAccess, false);
      assert.deepEqual(request.writablePaths, []);
      assert.equal(request.readOnlyPaths.length, 1);
      return { exitCode: 0, timedOut: false, stdout: "tests passed", stderr: "" };
    }
  };
}

test("local model stages inspect, diagnose, propose, verify, and measure without applying patches", async t => {
  const projectDirectory = await createProject(t);
  let generation = 0;
  const models = {
    async resolve(request) {
      assert.equal(request.task, "text.generate");
      return { available: true };
    },
    async generate(request, options) {
      assert.equal(request.task, "text.generate");
      assert.deepEqual(options.preferredExecution, ["local", "user-hosted"]);
      assert.equal(options.independenceMode, false);
      generation += 1;
      if (generation === 1) return { text: JSON.stringify({
        objective: "Improve the application module reliability",
        rationale: "A small, explicit implementation change can be checked against the unchanged baseline tests.",
        taskCategory: "reliability"
      }) };
      return { text: JSON.stringify({
        changes: [{ path: "src/app.js", content: "export const answer = 42;\n" }]
      }) };
    }
  };
  const stages = createModelDevelopmentStages({
    models, projectDirectory, sandbox: sandbox(), independenceMode: false
  });
  const readiness = await stages.checkAvailability();
  assert.equal(readiness.available, true);
  try {
    const result = await runDevelopmentCycle({
      task: "Improve reliability of the application module",
      stages
    });
    assert.equal(result.status, "reviewable");
    assert.equal(result.applyAuthorized, false);
    assert.equal(result.proposal.taskCategory, "reliability");
    assert.match(result.proposal.patchSha256, /^[a-f0-9]{64}$/);
    assert.equal(result.proposal.changedFiles.length, 1);
    assert.equal(generation, 2);
  } finally {
    await stages.cleanup();
  }
});

test("strict independence mode does not silently use a user-hosted model adapter", async t => {
  const projectDirectory = await createProject(t);
  const models = {
    async resolve(request) {
      assert.equal(request.independenceMode, true);
      return { available: false, reason: "No Freedom-owned local model is registered." };
    },
    async generate() { throw new Error("Must not be called."); }
  };
  const stages = createModelDevelopmentStages({
    models, projectDirectory, sandbox: sandbox(), independenceMode: true
  });
  const readiness = await stages.checkAvailability();
  assert.equal(readiness.available, false);
  assert.match(readiness.reason, /Freedom-owned local model/);
  await stages.cleanup();
});
