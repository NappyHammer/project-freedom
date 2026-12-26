import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ensurePrivateDirectory } from "./private-directory.js";

test("private app-data directory rejects symlinks and accepts a real directory", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "freedom-private-dir-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, "target");
  const link = path.join(root, "link");
  const real = path.join(root, "real");
  await mkdir(target);
  await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(ensurePrivateDirectory(link), /must be a real directory/);
  assert.equal(await ensurePrivateDirectory(real), real);
});
