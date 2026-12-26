import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("scheduled native iOS build cleanup cancels superseded or closed PR builds without interrupting active jobs", async () => {
  const workflow = await readFile(new URL("../.github/workflows/cancel-stale-ios-builds.yml", import.meta.url), "utf8");
  assert.match(workflow, /push:/);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /workflow_run:/);
  assert.ok(workflow.includes('workflows: ["Native iOS build", "Test Project Freedom", "Windows desktop installer"]'));
  assert.match(workflow, /types: \[completed\]/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /concurrency:[\s\S]*?group: cancel-stale-ios-builds[\s\S]*?cancel-in-progress: true/);
  assert.match(workflow, /actions:\s+write/);
  assert.match(workflow, /pull-requests:\s+read/);
  assert.match(workflow, /state: "all"/);
  assert.match(workflow, /head\.repo\?\.full_name !==/);
  assert.match(workflow, /pullRequest\.state === "closed" \|\| run\.head_sha !== currentHeadSha/);
  assert.match(workflow, /minimumStaleAgeMs = 5 \* 60 \* 1000/);
  assert.match(workflow, /Date\.now\(\) - Date\.parse\(run\.created_at\) >= minimumStaleAgeMs/);
  assert.match(workflow, /github\.rest\.pulls\.get/);
  assert.match(workflow, /currentPullRequest\.state === "closed"/);
  assert.match(workflow, /latest\.data\.head_sha !== currentPullRequest\.head\.sha/);
  assert.match(workflow, /Date\.now\(\) - Date\.parse\(latest\.data\.created_at\) < minimumStaleAgeMs/);
  assert.match(workflow, /\["queued", "pending", "waiting", "requested"\]/);
  assert.match(workflow, /getWorkflowRun/);
  assert.match(workflow, /forceCancelWorkflowRun/);
  assert.match(workflow, /\[404, 409\]\.includes\(error\.status\)/);
});

test("native iOS workflow clears stale queued runs before allocating a simulator runner", async () => {
  const workflow = await readFile(new URL("../.github/workflows/ios-build.yml", import.meta.url), "utf8");
  assert.match(workflow, /cancel-stale-ios-builds:/);
  assert.match(workflow, /actions:\s+write/);
  assert.match(workflow, /pull-requests:\s+read/);
  assert.match(workflow, /state: "all"/);
  assert.match(workflow, /run\.id !== context\.runId/);
  assert.match(workflow, /pullRequest\.state === "closed" \|\| run\.head_sha !== pullRequest\.head\.sha/);
  assert.match(workflow, /queuedStatuses = \["queued", "pending", "waiting", "requested"\]/);
  assert.match(workflow, /forceCancelWorkflowRun/);
  assert.match(workflow, /ios-simulator-build:[\s\S]*?needs: cancel-stale-ios-builds/);
  assert.match(workflow, /always\(\) && !cancelled\(\)/);
});
