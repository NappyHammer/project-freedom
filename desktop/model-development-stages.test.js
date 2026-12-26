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
      assert.equal(options.maxOutputTokens, 1024);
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
    assert.equal(result.proposal.reviewChanges.length, 1);
    assert.equal(result.proposal.reviewChanges[0].path, "src/app.js");
    assert.equal(result.proposal.reviewChanges[0].after, "export const answer = 42;\n");
    assert.equal(generation, 2);
  } finally {
    await stages.cleanup();
  }
});

test("does not label test-only verification as a performance measurement", async t => {
  const projectDirectory = await createProject(t);
  const stages = createModelDevelopmentStages({
    models: {
      async resolve() { return { available: true }; },
      async generate() { throw new Error("Measurement must not generate model output."); }
    },
    projectDirectory,
    sandbox: sandbox(),
    independenceMode: false
  });
  try {
    const inspect = await stages.inspect();
    assert.equal(inspect.ok, true);
    const measured = await stages.measure({
      inspect,
      diagnose: { taskCategory: "performance" },
      verify: { ok: true }
    });
    assert.equal(measured.ok, false);
    assert.match(measured.reason, /reproducible benchmark adapter/);
  } finally {
    await stages.cleanup();
  }
});

test("bounds total review content before exposing a proposal", async t => {
  const projectDirectory = await createProject(t);
  for (const name of ["large-a.js", "large-b.js", "large-c.js", "large-d.js", "large-e.js"]) {
    await fs.writeFile(path.join(projectDirectory, "src", name), "x".repeat(110_000));
  }
  let generation = 0;
  const models = {
    async resolve() { return { available: true }; },
    async generate() {
      generation += 1;
      if (generation === 1) return { text: JSON.stringify({
        objective: "Improve the source module reliability",
        rationale: "The candidate is intentionally small and bounded.",
        taskCategory: "reliability"
      }) };
      return { text: JSON.stringify({ changes: [
        { path: "src/large-a.js", content: "export const a = 1;\\n" },
        { path: "src/large-b.js", content: "export const b = 2;\\n" },
        { path: "src/large-c.js", content: "export const c = 3;\\n" },
        { path: "src/large-d.js", content: "export const d = 4;\\n" },
        { path: "src/large-e.js", content: "export const e = 5;\\n" }
      ] }) };
    }
  };
  const stages = createModelDevelopmentStages({
    models, projectDirectory, sandbox: sandbox(), independenceMode: false
  });
  try {
    const inspect = await stages.inspect();
    assert.equal(inspect.ok, true);
    const diagnose = await stages.diagnose({
      task: "Improve source module reliability", inspect
    });
    assert.equal(diagnose.ok, true);
    const proposed = await stages.propose({
      task: "Improve source module reliability", inspect, diagnose
    });
    assert.equal(proposed.ok, false);
    assert.match(proposed.reason, /too large to safely present/);
    assert.equal(generation, 2);
  } finally {
    await stages.cleanup();
  }
});

test("rejects credential-like content in proposed review diffs", async t => {
  const projectDirectory = await createProject(t);
  let generation = 0;
  const models = {
    async resolve() { return { available: true }; },
    async generate() {
      generation += 1;
      if (generation === 1) return { text: JSON.stringify({
        objective: "Improve the application module reliability",
        rationale: "The proposed code is intentionally rejected because it contains a credential.",
        taskCategory: "reliability"
      }) };
      return { text: JSON.stringify({
        changes: [{
          path: "src/app.js",
          content: 'export const apiKey = "ghp_abcdefghijklmnopqrstuvwxyz1234567890";\\n'
        }]
      }) };
    }
  };
  const stages = createModelDevelopmentStages({
    models, projectDirectory, sandbox: sandbox(), independenceMode: false
  });
  try {
    const result = await runDevelopmentCycle({
      task: "Improve reliability of the application module",
      stages
    });
    assert.equal(result.status, "blocked");
    assert.equal(result.stage, "propose");
    assert.equal(result.reason, "A required stage did not pass.");
    assert.equal(result.proposal, undefined);
    assert.equal(result.learningContext.patchSha256, null);
    assert.equal(JSON.stringify(result).includes("ghp_"), false);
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

test("redacts credentials and private keys from inspected source excerpts", async t => {
  const projectDirectory = await createProject(t);
  const secrets = [
    "ghp_abcdefghijklmnopqrstuvwxyz1234567890",
    "eyJhbGciOiJIUzI1NiJ9.payload.signature",
    "db-password-should-never-leak",
    "-----BEGIN PRIVATE KEY-----\\nprivate-key-material\\n-----END PRIVATE KEY-----",
    "db-user:db-password@localhost"
  ];
  await fs.writeFile(path.join(projectDirectory, "src", "app.js"), [
    'export const apiKey = "' + secrets[0] + '";',
    'export const authorization = "Bearer ' + secrets[1] + '";',
    'export const password = "' + secrets[2] + '";',
    'export const signingKey = "' + secrets[3] + '";',
    'export const database = "postgres://' + secrets[4] + '/freedom";'
  ].join("\\n"));
  const models = {
    async resolve() { return { available: true }; },
    async generate() { throw new Error("Inspection must not invoke the model."); }
  };
  const stages = createModelDevelopmentStages({
    models, projectDirectory, sandbox: sandbox(), independenceMode: false
  });
  try {
    const result = await stages.inspect({});
    assert.equal(result.ok, true);
    const excerpts = JSON.stringify(result.sourceExcerpts);
    for (const secret of secrets) assert.equal(excerpts.includes(secret), false, "source excerpt leaked a credential");
    assert.match(excerpts, /REDACTED/);
  } finally {
    await stages.cleanup();
  }
});

test("native Swift tasks use the pinned offline Swift profile and produce review-only changes", async t => {
  const projectDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-swift-cycle-"));
  t.after(() => fs.rm(projectDirectory, { recursive: true, force: true }));
  await fs.mkdir(path.join(projectDirectory, "ios", "Sources", "FreedomCore"), { recursive: true });
  await fs.mkdir(path.join(projectDirectory, "ios", "Tests", "FreedomCoreTests"), { recursive: true });
  const manifest = `// swift-tools-version: 6.1
import PackageDescription
let package = Package(
  name: "FreedomCore",
  products: [.library(name: "FreedomCore", targets: ["FreedomCore"])],
  targets: [
    .target(name: "FreedomCore", path: "Sources/FreedomCore"),
    .testTarget(name: "FreedomCoreTests", dependencies: ["FreedomCore"], path: "Tests/FreedomCoreTests")
  ]
)
`;
  const originalSource = "public struct Tokenizer { public init() {} }\n";
  await fs.writeFile(path.join(projectDirectory, "ios", "Package.swift"), manifest);
  await fs.writeFile(path.join(projectDirectory, "ios", "Sources", "FreedomCore", "Tokenizer.swift"), originalSource);
  await fs.writeFile(path.join(projectDirectory, "ios", "Tests", "FreedomCoreTests", "TokenizerTests.swift"),
    "import XCTest\nfinal class TokenizerTests: XCTestCase { func testBaseline() {} }\n");

  let generation = 0;
  const prompts = [];
  const requests = [];
  const swiftSandbox = {
    isolation: "container",
    profiles: ["swift-test"],
    async checkAvailability({ profile }) {
      assert.equal(profile, "swift-test");
      return { available: true };
    },
    async run(request) {
      requests.push(request);
      assert.equal(request.executable, "swift");
      assert.deepEqual(request.args, [
        "test", "--package-path", "ios",
        "--disable-automatic-resolution", "--scratch-path", "/build"
      ]);
      assert.equal(request.networkAccess, false);
      assert.deepEqual(request.writablePaths, []);
      return { exitCode: 0, timedOut: false, stdout: "Swift tests passed", stderr: "" };
    }
  };
  const stages = createModelDevelopmentStages({
    models: {
      async resolve() { return { available: true }; },
      async generate(request) {
        prompts.push(request.prompt);
        generation += 1;
        if (generation === 1) return { text: JSON.stringify({
          objective: "Improve the Swift tokenizer reliability",
          rationale: "A bounded tokenizer change can be verified by the offline Swift package suite.",
          taskCategory: "reliability"
        }) };
        return { text: JSON.stringify({ changes: [
          { path: "ios/Sources/FreedomCore/Tokenizer.swift", content: "public struct Tokenizer {\\n  public init() {}\\n  public let version = 2\\n}\\n" },
          { path: "ios/Tests/FreedomCoreTests/TokenizerRegressionTests.swift", content: "import XCTest\\nfinal class TokenizerRegressionTests: XCTestCase { func testVersion() {} }\\n" }
        ] }) };
      }
    },
    projectDirectory,
    sandbox: swiftSandbox,
    independenceMode: false
  });
  try {
    const result = await runDevelopmentCycle({
      task: "Improve the native Swift iOS tokenizer reliability",
      stages
    });
    assert.equal(result.status, "reviewable");
    assert.equal(result.applyAuthorized, false);
    assert.equal(result.proposal.changedFiles.length, 2);
    assert.equal(result.proposal.reviewChanges.length, 2);
    assert.equal(result.proposal.tests[0].name, "Swift package test suite");
    assert.equal(requests.length, 2);
    assert.ok(prompts[0].includes("Tokenizer.swift"));
    assert.ok(prompts[1].includes(".swift and .md only"));
    assert.equal(await fs.readFile(path.join(projectDirectory, "ios", "Sources", "FreedomCore", "Tokenizer.swift"), "utf8"), originalSource);
    await assert.rejects(fs.stat(path.join(projectDirectory, "ios", "Tests", "FreedomCoreTests", "TokenizerRegressionTests.swift")));
  } finally {
    await stages.cleanup();
  }
});
