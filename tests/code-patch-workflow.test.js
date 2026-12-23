import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("autonomous code runner pins every external action and keeps validation least-privileged", async () => {
  const workflow = await readFile(new URL("../.github/workflows/code-patch-queue.yml", import.meta.url), "utf8");
  const actions = [...workflow.matchAll(/^\s+uses:\s+([^\s]+)$/gm)].map(match => match[1]);
  assert.ok(actions.length >= 4);
  assert.ok(actions.every(action => /@[a-f0-9]{40}$/.test(action)), "every external action must be pinned to a full commit SHA");
  assert.match(workflow, /validate:[\s\S]*?permissions:\s*\n\s+contents: read/);
  assert.match(workflow, /open-pull-request:[\s\S]*?permissions:\s*\n\s+contents: write\s*\n\s+pull-requests: write/);
  assert.match(workflow, /claim:[\s\S]*?permissions:\s*\n\s+id-token: write/);
  assert.match(workflow, /report-status:[\s\S]*?permissions:\s*\n\s+id-token: write/);
});


test("candidate pull requests are gated on isolated validation and never auto-merge or deploy", async () => {
  const workflow = await readFile(new URL("../.github/workflows/code-patch-queue.yml", import.meta.url), "utf8");
  const validateStart = workflow.indexOf("  validate:");
  const pullRequestStart = workflow.indexOf("  open-pull-request:");
  const reportStart = workflow.indexOf("  report-status:");
  assert.ok(validateStart >= 0 && pullRequestStart > validateStart && reportStart > pullRequestStart);
  const validate = workflow.slice(validateStart, pullRequestStart);
  const pullRequest = workflow.slice(pullRequestStart, reportStart);
  assert.ok(validate.indexOf("node scripts/validate-self-improvement-patch.js") <
    validate.indexOf("git apply --check"));
  assert.ok(validate.indexOf("npm test") < validate.indexOf("wrangler@4 deploy --dry-run"));
  assert.match(pullRequest, /needs:\s*\[claim, validate\]/);
  assert.match(pullRequest, /needs\.validate\.result == 'success'/);
  assert.match(pullRequest, /persist-credentials:\s*false/);
  assert.doesNotMatch(workflow, /gh\s+pr\s+merge|gh\s+repo\s+deploy|wrangler(?:@\d+)?\s+deploy(?!\s+--dry-run)/i);
  assert.match(workflow, /if:\s*always\(\)\s*&&\s*needs\.claim\.outputs\.has_candidate == 'true'/);
  assert.match(workflow, /\/automation\/code-patches\/complete/);
});
