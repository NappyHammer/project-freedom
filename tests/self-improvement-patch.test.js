import test from "node:test";
import assert from "node:assert/strict";
import { validateSelfImprovementPatch } from "../scripts/validate-self-improvement-patch.js";

const diff = (path, body = "+const value = 1;") =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n${body}\n`;

test("allows safe UI, documentation, and test changes", () => {
  const result = validateSelfImprovementPatch(diff("index.html") + diff("styles.css") + diff("docs/SELF-IMPROVEMENT.md") + diff("backend/src/example.test.js"));
  assert.equal(result.ok, true);
  assert.deepEqual(result.paths, ["index.html", "styles.css", "docs/SELF-IMPROVEMENT.md", "backend/src/example.test.js"]);
});

test("rejects protected application and model-runtime entry points including case variants", () => {
  for (const path of ["app.js", "model-worker.js", "scripts/validate-self-improvement-patch.js", "tests/self-improvement-patch.test.js", "APP.js", "Scripts/Validate-self-improvement-patch.js", "Tests/Self-improvement-patch.test.js"]) {
    assert.equal(validateSelfImprovementPatch(diff(path)).ok, false, path);
  }
});

test("rejects Windows path separators that could alias paths on Windows", () => {
  for (const path of ["docs\\\\..\\\\backend\\\\src\\\\worker.js", "tests\\\\..\\\\scripts\\\\validate-self-improvement-patch.js"]) {
    assert.equal(validateSelfImprovementPatch(diff(path)).ok, false, path);
  }
});

test("rejects changes to authentication, worker, and deployment configuration", () => {
  for (const path of ["backend/src/worker.js", "backend/src/access-auth.js", "backend/src/firebase-auth.js", "backend/src/worker.test.js", "backend/src/auth.test.js", "backend/src/github-actions-auth.test.js", "backend/src/secret-vault.test.js", "tests/safety-policy.test.js", "backend/wrangler.toml", ".github/workflows/test.yml", "package.json"]) {
    assert.equal(validateSelfImprovementPatch(diff(path)).ok, false, path);
  }
});

test("rejects path traversal, absolute paths, binary changes, and deletions", () => {
  assert.equal(validateSelfImprovementPatch(diff("../secrets.txt")).ok, false);
  assert.equal(validateSelfImprovementPatch(diff("/etc/passwd")).ok, false);
  assert.equal(validateSelfImprovementPatch(diff("app.js").replace("+const value = 1;", "GIT binary patch")).ok, false);
  assert.equal(validateSelfImprovementPatch(diff("app.js").replace("+const value = 1;", "deleted file mode 100644")).ok, false);
});

test("rejects alternate streams, reserved device names, and unsafe path segments", () => {
  for (const path of [
    "docs/guide.md:alternate-stream",
    "docs/CON.md",
    "docs/trailing./guide.md",
    "docs/trailing /guide.md",
    "docs/-option.md",
    "docs/control\u0001.md"
  ]) {
    assert.equal(validateSelfImprovementPatch(diff(path)).ok, false, path);
  }
});

test("rejects empty and oversized patches", () => {
  assert.equal(validateSelfImprovementPatch("").ok, false);
  assert.equal(validateSelfImprovementPatch("x".repeat(100_001)).ok, false);
});

test("rejects unified diff markers that redirect an allowlisted header to a protected path", () => {
  const redirected = diff("app.js").replace("--- a/app.js", "--- a/.github/workflows/test.yml").replace("+++ b/app.js", "+++ b/.github/workflows/test.yml");
  assert.equal(validateSelfImprovementPatch(redirected).ok, false);
});
