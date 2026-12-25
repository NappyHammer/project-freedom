import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

const MAX_STORE_BYTES = 256 * 1024;

function validateRecords(records) {
  if (!Array.isArray(records) || records.length > 256) {
    throw new TypeError("Pairing device store must contain at most 256 device records.");
  }
  for (const record of records) {
    if (!record || typeof record !== "object" ||
        typeof record.id !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(record.id) ||
        typeof record.name !== "string" || record.name.length < 1 || record.name.length > 80 ||
        typeof record.tokenDigest !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(record.tokenDigest) ||
        !Array.isArray(record.scopes) || record.scopes.length > 6 ||
        record.scopes.some(scope => typeof scope !== "string" || scope.length > 64) ||
        !Number.isFinite(record.createdAt) ||
        !(record.revokedAt === null || Number.isFinite(record.revokedAt))) {
      throw new TypeError("Pairing device store contains an invalid record.");
    }
  }
}

/**
 * Private, atomic persistence for device metadata and token digests.
 * Plaintext device bearer tokens are never written to disk.
 * This protects file access with OS permissions, not encryption at rest.
 */
export function createNodePairingDeviceStore(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new TypeError("A pairing device store path is required.");
  }
  const target = path.resolve(filePath);
  const directory = path.dirname(target);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const directoryInfo = lstatSync(directory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error("Pairing store directory must be a real directory.");
  }
  try {
    if (existsSync(target)) {
      const info = lstatSync(target);
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new Error("Pairing store must be a regular file, not a symlink.");
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  function load() {
    let raw;
    try {
      const fd = openSync(target, "r" | (typeof constants !== "undefined" ? 0 : 0));
      try { raw = readFileSync(fd, "utf8"); } finally { closeSync(fd); }
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    if (Buffer.byteLength(raw, "utf8") > MAX_STORE_BYTES) {
      throw new Error("Pairing device store exceeds its size limit.");
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      throw new Error("Pairing device store is corrupt; refusing to overwrite it.");
    }
    validateRecords(parsed);
    return parsed;
  }

  function save(records) {
    validateRecords(records);
    const raw = JSON.stringify(records);
    if (Buffer.byteLength(raw, "utf8") > MAX_STORE_BYTES) {
      throw new Error("Pairing device store exceeds its size limit.");
    }
    const temporary = `${target}.${randomBytes(8).toString("hex")}.tmp`;
    let fd;
    try {
      fd = openSync(temporary, "wx", 0o600);
      writeFileSync(fd, raw, "utf8");
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(temporary, target);
      // Re-apply permissions if replacing an existing file.
      const finalFd = openSync(target, "r+");
      try { fsyncSync(finalFd); } finally { closeSync(finalFd); }
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(temporary); } catch {}
      throw error;
    }
  }

  return Object.freeze({ load, save });
}
