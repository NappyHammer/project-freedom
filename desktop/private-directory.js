import { mkdir, lstat, chmod } from "node:fs/promises";

/** Create a private app-data directory without following a pre-existing symlink. */
export async function ensurePrivateDirectory(directory, {
  mkdirImpl = mkdir,
  lstatImpl = lstat,
  chmodImpl = chmod
} = {}) {
  if (typeof directory !== "string" || !directory.trim()) {
    throw new TypeError("A private directory path is required.");
  }
  await mkdirImpl(directory, { recursive: true, mode: 0o700 });
  const info = await lstatImpl(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error("Private app-data path must be a real directory.");
  }
  await chmodImpl(directory, 0o700);
  return directory;
}
