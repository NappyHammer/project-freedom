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
