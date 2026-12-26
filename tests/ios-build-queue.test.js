import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("scheduled cleanup cancels superseded and closed PR builds without interrupting current runs", async () => {
  const workflow = await readFile(new URL("../.github/workflows/cancel-stale-ios-builds.yml", import.meta.url), "utf8");
  assert.match(workflow, /push:/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /workflow_run:/);
  assert.match(workflow, /types: \[completed\]/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /actions:\s+write/);
  assert.match(workflow, /pull-requests:\s+read/);
  assert.match(workflow, /state: "all"/);
  assert.match(workflow, /openPRByBranch/);
  assert.match(workflow, /isClosedOnly/);
  assert.match(workflow, /state !== "closed"/);
  assert.match(workflow, /workflows: \["Native iOS build", "Test Project Freedom", "Windows desktop installer"\]/);
  assert.match(workflow, /head\.repo\?\.full_name ===/);
  assert.match(workflow, /item\\.number === representative\\.number/);
  assert.match(workflow, /item\\.head\\?\\.sha === currentHeadSha/);
  assert.match(workflow, /latest\\.data\\.pull_requests/);
  assert.match(workflow, /\["queued", "pending", "waiting", "requested"\]/);
  assert.match(workflow, /getWorkflowRun/);
  assert.match(workflow, /forceCancelWorkflowRun/);
  assert.match(workflow, /\[404, 409\]\.includes\(error\.status\)/);
});
