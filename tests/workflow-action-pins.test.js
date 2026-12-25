import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

test("all GitHub Actions workflow dependencies are pinned to full commit SHAs", async () => {
  const directory = new URL("../.github/workflows/", import.meta.url);
  const names = (await readdir(directory)).filter(name => name.endsWith(".yml") || name.endsWith(".yaml"));
  assert.ok(names.length > 0);
  const unpinned = [];
  for (const name of names) {
    const content = await readFile(new URL(name, directory), "utf8");
    for (const match of content.matchAll(/^\s*(?:-\s*)?uses:\s+([^\s]+)$/gm)) {
      if (!/@[a-f0-9]{40}$/.test(match[1])) unpinned.push(name + ": " + match[1]);
    }
  }
  assert.deepEqual(unpinned, [], "workflow actions must use immutable full-SHA references");
});

test("production Worker deployment is manual-only and validates before publishing", async () => {
  const workflow = await readFile(new URL("../.github/workflows/deploy-agent.yml", import.meta.url), "utf8");
  assert.match(workflow, /^on:\\n  workflow_dispatch:\\s*$/m,
    "production deployment must require an explicit workflow dispatch");
  assert.doesNotMatch(workflow, /^  (?:push|pull_request):/m,
    "merging or opening a PR must not automatically deploy the Worker");
  assert.ok(workflow.indexOf("Run regression tests before deployment") < workflow.indexOf("Deploy Worker with per-user Firebase or Access authentication"));
  assert.ok(workflow.indexOf("Validate deployment configuration") < workflow.indexOf("Deploy Worker with per-user Firebase or Access authentication"));
  assert.match(workflow, /Smoke-test deployed Worker health endpoint/);
});
