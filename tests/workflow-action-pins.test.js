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
