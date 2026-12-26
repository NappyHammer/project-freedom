import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("scheduled cleanup cancels superseded and closed PR builds without interrupting current runs", async () => {
  const workflow = await readFile(new URL("../.github/workflows/cancel-stale-ios-builds.yml", import.meta.url), "utf8");
  assert.match(workflow, /push:/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /workflow_run:/);
  assert.match(workflow, /workflows: \["Native iOS build", "Test Project Freedom", "Windows desktop installer"\]/);
  assert.match(workflow, /types: \[completed\]/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /actions:\s+write/);
  assert.match(workflow, /pull-requests:\s+read/);
  assert.match(workflow, /state: "all"/);
  assert.match(workflow, /openPRByBranch/);
  assert.match(workflow, /isClosedOnly/);
  assert.match(workflow, /processedBranches/);
  assert.match(workflow, /pr\.head\.repo\?\.full_name/);
  assert.match(workflow, /run\.head_sha !== currentHeadSha/);
  assert.match(workflow, /latest\.data\.head_sha === currentHeadSha/);
  assert.match(workflow, /state !== "closed"/);
  assert.match(workflow, /\\[\"queued\", \"pending\", \"waiting\", \"requested\"\\]/);
  assert.match(workflow, /forceCancelWorkflowRun/);
});

test("native iOS workflow clears stale queued runs before allocating a simulator runner", async () => {
  const workflow = await readFile(new URL("../.github/workflows/ios-build.yml", import.meta.url), "utf8");
  assert.match(workflow, /cancel-stale-ios-builds:/);
  assert.match(workflow, /actions:\s+write/);
  assert.match(workflow, /pull-requests:\s+read/);
  assert.match(workflow, /state: "all"/);
  assert.match(workflow, /openPRByBranch/);
  assert.match(workflow, /isClosedOnly/);
  assert.match(workflow, /processedBranches/);
  assert.match(workflow, /run\.id !== context\.runId/);
  assert.match(workflow, /isClosedOnly \|\| run\.head_sha !== currentHeadSha/);
  assert.match(workflow, /latest\.data\.head_sha === currentHeadSha/);
  assert.match(workflow, /minimumStaleAgeMs = 0/);
  assert.match(workflow, /openPullRequests\.some/);
  assert.match(workflow, /queuedStatuses = \["queued", "pending", "waiting", "requested"\]/);
  assert.match(workflow, /forceCancelWorkflowRun/);
  assert.match(workflow, /ios-simulator-build:[\s\S]*?needs: cancel-stale-ios-builds/);
  assert.match(workflow, /always\(\) && !cancelled\(\)/);
});
