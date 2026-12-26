import test from "node:test";
import assert from "node:assert/strict";
import { validateSelfImprovementPatch } from "../scripts/validate-self-improvement-patch.js";

const diff = (path, body = "+const value = 1;") =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n${body}\n`;

test("allows documentation-only candidates", () => {
  const result = validateSelfImprovementPatch(diff("README.md") + diff("docs/SELF-IMPROVEMENT.md"));
  assert.equal(result.ok, true);
  assert.deepEqual(result.paths, ["README.md", "docs/SELF-IMPROVEMENT.md"]);
});

test("rejects changes to authentication, worker, and deployment configuration", () => {
  for (const path of ["app.js", "index.html", "styles.css", "model-worker.js", "tests/safety-policy.test.js", "backend/src/example.test.js", "backend/src/worker.js", "backend/src/access-auth.js", "backend/src/firebase-auth.js", "backend/src/worker.test.js", "backend/src/auth.test.js", "backend/src/github-actions-auth.test.js", "backend/src/secret-vault.test.js", "backend/wrangler.toml", ".github/workflows/test.yml", "package.json"]) {
    assert.equal(validateSelfImprovementPatch(diff(path)).ok, false, path);
  }
});

test("rejects path traversal, absolute paths, binary changes, and deletions", () => {
  assert.equal(validateSelfImprovementPatch(diff("../secrets.txt")).ok, false);
  assert.equal(validateSelfImprovementPatch(diff("/etc/passwd")).ok, false);
  assert.equal(validateSelfImprovementPatch(diff("docs/SELF-IMPROVEMENT.md").replace("+const value = 1;", "GIT binary patch")).ok, false);
  assert.equal(validateSelfImprovementPatch(diff("docs/SELF-IMPROVEMENT.md").replace("+const value = 1;", "deleted file mode 100644")).ok, false);
});

test("rejects empty and oversized patches", () => {
  assert.equal(validateSelfImprovementPatch("").ok, false);
  assert.equal(validateSelfImprovementPatch("x".repeat(100_001)).ok, false);
});

test("rejects unified diff markers that redirect an allowlisted header to a protected path", () => {
  const redirected = diff("README.md").replace("--- a/README.md", "--- a/.github/workflows/test.yml").replace("+++ b/README.md", "+++ b/.github/workflows/test.yml");
  assert.equal(validateSelfImprovementPatch(redirected).ok, false);
});
