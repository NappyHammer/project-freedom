import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createIsolatedPatchWorkspace } from "./patch-workspace.js";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-patch-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("creates an isolated copy and leaves the selected project unchanged", async t => {
  const project = await fixture(t);
  await fs.mkdir(path.join(project, "core"));
  await fs.writeFile(path.join(project, "core", "engine.js"), "export const value = 1;\n");
  const workspace = await createIsolatedPatchWorkspace(project);
  t.after(() => workspace.close());
  assert.equal(await workspace.readFile("core/engine.js"), "export const value = 1;\n");
  await workspace.writeFile("core/engine.js", "export const value = 2;\n");
  assert.equal(await fs.readFile(path.join(project, "core", "engine.js"), "utf8"), "export const value = 1;\n");
  const changes = await workspace.listChanges();
  assert.deepEqual({
    path: changes[0].path,
    additions: changes[0].additions,
    deletions: changes[0].deletions,
    created: changes[0].created
  }, { path: "core/engine.js", additions: 1, deletions: 1, created: false });
  assert.match(changes[0].beforeHash, /^[a-f0-9]{64}$/);
  assert.match(changes[0].afterHash, /^[a-f0-9]{64}$/);
  const reviewChanges = await workspace.getReviewChanges();
  assert.deepEqual(reviewChanges.map(change => ({
    path: change.path, before: change.before, after: change.after
  })), [{
    path: "core/engine.js",
    before: "export const value = 1;\n",
    after: "export const value = 2;\n"
  }]);
  const fingerprint = await workspace.patchFingerprint();
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(await workspace.patchFingerprint(), fingerprint);
  await workspace.writeFile("core/engine.js", "export const value = 3;\\n");
  assert.notEqual(await workspace.patchFingerprint(), fingerprint);
});

test("blocks traversal, secret paths, and protected project controls", async t => {
  const project = await fixture(t);
  await fs.writeFile(path.join(project, "safe.js"), "export {};\n");
  const workspace = await createIsolatedPatchWorkspace(project);
  t.after(() => workspace.close());
  await assert.rejects(() => workspace.writeFile("../escape.js", "no"), /Unsafe or protected/);
  for (const unsafePath of [
    "core/engine.js:alternate-stream",
    "core/CON.js",
    "core/trailing./engine.js",
    "core/trailing /engine.js",
    "core/-option.js",
    "core/control\u0001.js"
  ]) {
    await assert.rejects(() => workspace.writeFile(unsafePath, "no"), /Unsafe or protected/);
    await assert.rejects(() => workspace.readFile(unsafePath), /Unsafe or protected/);
  }
  await assert.rejects(() => workspace.writeFile("core/self-improvement-policy.js", "no"), /Unsafe or protected/);
  await assert.rejects(() => workspace.writeFile("core/security.js", "no"), /Unsafe or protected/);
  await assert.rejects(() => workspace.writeFile("secrets.json", "no"), /Unsafe or protected/);
  await assert.rejects(() => workspace.writeFile(".github/workflows/ci.yml", "no"), /Unsafe or protected/);
  for (const protectedPath of [
    "desktop/windows-sandbox.js", "desktop/docker-sandbox-adapter.js", "desktop/docker-sandbox-adapter.test.js", "desktop/owned-gguf-model-adapter.js", "desktop/owned-gguf-model-adapter.test.js", "desktop/owned-gguf-model-config.js", "desktop/owned-gguf-model-config.test.js", "desktop/sandboxed-test-runner.js",
    "desktop/model-development-stages.js", "desktop/model-development-stages.test.js",
    "desktop/runtime.js", "desktop/pairing-manager.js", "desktop/pairing-device-store.js",
    "desktop/patch-workspace.js", "desktop/freedom-runtime.js",
    "desktop/development-learning-store.js", "desktop/start.js",
    "desktop/windows/launcher.cs", "desktop/windows/installer.iss",
    "core/development-cycle.js", "core/model-runtime.js",
    "Scripts/validate-self-improvement-patch.js",
    "Tests/self-improvement-patch.test.js",
    "Backend/src/worker.js",
    "APP.js",
    "IOS/App/ProjectFreedomApp.swift",
    "Core/Security.js"
  ]) {
    await assert.rejects(() => workspace.writeFile(protectedPath, "no"), /Unsafe or protected/);
  }
});

test("keeps existing test files read-only while allowing new regression tests", async t => {
  const project = await fixture(t);
  await fs.mkdir(path.join(project, "tests"), { recursive: true });
  await fs.writeFile(path.join(project, "tests", "existing.test.js"), "test('existing', () => {});\\n");
  const workspace = await createIsolatedPatchWorkspace(project);
  t.after(() => workspace.close());
  await assert.rejects(
    () => workspace.writeFile("tests/existing.test.js", "test('weakened', () => {});\\n"),
    /Existing test files are read-only/
  );
  await workspace.writeFile("tests/new-regression.test.js", "test('new', () => {});\\n");
  const changes = await workspace.listChanges();
  assert.deepEqual(changes.map(change => change.path), ["tests/new-regression.test.js"]);
});

test("enforces changed-file and changed-line limits", async t => {
  const project = await fixture(t);
  await fs.writeFile(path.join(project, "one.js"), "one\n");
  const workspace = await createIsolatedPatchWorkspace(project);
  t.after(() => workspace.close());
  const huge = Array.from({ length: 2002 }, (_, index) => `line-${index}`).join("\n");
  await assert.rejects(() => workspace.writeFile("one.js", huge), /workspace limit/);
  await workspace.writeFile("new.js", "export {};\n");
  assert.equal((await workspace.listChanges()).length, 1);
});

test("does not copy symlink targets and removes its temporary workspace on close", async t => {
  const project = await fixture(t);
  const outside = await fixture(t);
  await fs.writeFile(path.join(outside, "private.js"), "export const privateValue = 1;");
  await fs.symlink(outside, path.join(project, "linked"), "dir");
  const workspace = await createIsolatedPatchWorkspace(project);
  const root = workspace.root;
  t.after(() => workspace.close());
  await assert.rejects(() => workspace.readFile("linked/private.js"));
  await workspace.close();
  await assert.rejects(() => fs.stat(root), error => error.code === "ENOENT");
  await assert.rejects(() => workspace.readFile("anything"), /closed/);
});

test("requires an explicit project directory", async () => {
  await assert.rejects(() => createIsolatedPatchWorkspace(" "), /explicit project directory/);
});


test("rejects workspace parents inside the selected project", async t => {
  const project = await fixture(t);
  await assert.rejects(
    () => createIsolatedPatchWorkspace(project, { workspaceParent: project }),
    /cannot be inside the selected project/
  );
  const nested = path.join(project, "nested");
  await fs.mkdir(nested);
  await assert.rejects(
    () => createIsolatedPatchWorkspace(project, { workspaceParent: nested }),
    /cannot be inside the selected project/
  );
});

test("does not copy or expose authentication, Worker, deployment, or capability controls", async t => {
  const project = await fixture(t);
  const protectedFiles = [
    "scripts/validate-self-improvement-patch.js",
    "tests/self-improvement-patch.test.js",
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
    "ios/App/ProjectFreedomApp.swift",
    "ios/App/LocalModelsView.swift",
    "ios/App/LocalMediaView.swift",
    "ios/Sources/FreedomCore/PocketPalClient.swift",
    "ios/App/ProjectFreedom.entitlements",
    "desktop/certificate-manager.js",
    ".github/dependabot.yml"
  ];
  for (const relative of protectedFiles) {
    const target = path.join(project, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, "protected control");
  }
  const workspace = await createIsolatedPatchWorkspace(project);
  t.after(() => workspace.close());
  for (const relative of protectedFiles) {
    await assert.rejects(() => workspace.readFile(relative), /Unsafe or protected/);
    await assert.rejects(() => workspace.writeFile(relative, "modified"), /Unsafe or protected/);
  }
  assert.deepEqual(await workspace.listChanges(), []);
});

test("keeps the Swift package manifest readable for offline verification but immutable", async t => {
  const project = await fixture(t);
  const manifest = "// swift-tools-version: 6.1\nimport PackageDescription\nlet package = Package(name: \"FreedomCore\")\n";
  await fs.mkdir(path.join(project, "ios"), { recursive: true });
  await fs.writeFile(path.join(project, "ios", "Package.swift"), manifest);
  const workspace = await createIsolatedPatchWorkspace(project);
  t.after(() => workspace.close());
  assert.equal(await workspace.readFile("ios/Package.swift"), manifest);
  await assert.rejects(
    () => workspace.writeFile("ios/Package.swift", manifest + "// altered\n"),
    /Unsafe or protected/
  );
  assert.deepEqual(await workspace.listChanges(), []);
});
