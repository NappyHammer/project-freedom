/**
 * Node.js file adapter for a user-owned workstation runtime.
 * Files are private to the current OS account by default (0700 directory,
 * 0600 records). This adapter does not encrypt data at rest.
 */
import { constants } from "node:fs";
import { mkdir, open, readdir, rename, unlink, chmod } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,255}$/;

function encodeKey(key) {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) {
    throw new TypeError("Memory adapter keys must be stable lowercase identifiers.");
  }
  return Buffer.from(key, "utf8").toString("hex") + ".memory";
}

function decodeKey(filename) {
  if (!filename.endsWith(".memory")) return null;
  const hex = filename.slice(0, -7);
  if (!hex || hex.length % 2 || !/^[0-9a-f]+$/.test(hex)) return null;
  const key = Buffer.from(hex, "hex").toString("utf8");
  return KEY_PATTERN.test(key) ? key : null;
}

export function createNodeFileMemoryAdapter(directory) {
  if (typeof directory !== "string" || !directory.trim()) {
    throw new TypeError("A workstation memory directory is required.");
  }
  const root = path.resolve(directory);
  async function prepare() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    try { await chmod(root, 0o700); } catch {}
  }
  function fileFor(key) {
    return path.join(root, encodeKey(key));
  }
  return {
    async getItem(key) {
      await prepare();
      let handle;
      try {
        handle = await open(fileFor(key), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        return await handle.readFile("utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      } finally {
        await handle?.close();
      }
    },
    async setItem(key, value) {
      if (typeof value !== "string") throw new TypeError("Memory adapter values must be strings.");
      await prepare();
      const destination = fileFor(key);
      const temporary = path.join(root, "." + randomUUID() + ".tmp");
      let handle;
      try {
        handle = await open(temporary, "wx", 0o600);
        await handle.writeFile(value, "utf8");
        await handle.sync();
        await handle.close();
        handle = null;
        await rename(temporary, destination);
      } finally {
        await handle?.close();
        await unlink(temporary).catch(() => {});
      }
    },
    async removeItem(key) {
      await prepare();
      try { await unlink(fileFor(key)); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    },
    async listKeys(prefix) {
      if (typeof prefix !== "string") throw new TypeError("A memory key prefix is required.");
      await prepare();
      const names = await readdir(root);
      return names.map(decodeKey).filter(key => key !== null && key.startsWith(prefix)).sort();
    }
  };
}
