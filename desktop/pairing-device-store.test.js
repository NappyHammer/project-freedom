import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createNodePairingDeviceStore, hasOwnerOnlyMode } from "./pairing-device-store.js";

function sample() {
  return [{
    id: "0123456789abcdef",
    name: "Freedom iPhone",
    tokenDigest: Buffer.alloc(32, 7).toString("base64url"),
    scopes: ["chat.use", "models.list"],
    createdAt: 1234,
    revokedAt: null
  }];
}

test("permission validation uses POSIX modes only where the platform supports them", () => {
  assert.equal(hasOwnerOnlyMode(0o600, "linux"), true);
  assert.equal(hasOwnerOnlyMode(0o640, "linux"), false);
  assert.equal(hasOwnerOnlyMode(0o666, "win32"), true);
});

test("pairing device store atomically persists only token digests with private permissions", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "freedom-device-store-"));
  try {
    const file = path.join(directory, "private", "devices.json");
    const store = createNodePairingDeviceStore(file);
    store.save(sample());
    assert.deepEqual(store.load(), sample());
    const info = await stat(file);
    if (process.platform === "win32") {
      assert.equal(hasOwnerOnlyMode(info.mode), true);
    } else {
      assert.equal(info.mode & 0o777, 0o600);
    }
    const raw = await readFile(file, "utf8");
    assert.equal(raw.includes(Buffer.alloc(32, 7).toString("base64url")), true);
    assert.equal(raw.includes("plain-device-token"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pairing device store refuses corrupt or malformed records without overwriting them", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "freedom-device-store-"));
  try {
    const file = path.join(directory, "devices.json");
    await writeFile(file, "{broken", { mode: 0o600 });
    const store = createNodePairingDeviceStore(file);
    assert.throws(() => store.load(), /corrupt/);
    assert.equal(await readFile(file, "utf8"), "{broken");
    assert.throws(() => store.save([{ id: "../bad" }]), /invalid record/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pairing device store rejects symlink targets", async t => {
  if (process.platform === "win32") return t.skip("Windows symlink creation may require elevated privileges or Developer Mode.");
  const directory = await mkdtemp(path.join(os.tmpdir(), "freedom-device-store-"));
  try {
    const target = path.join(directory, "target.json");
    const link = path.join(directory, "devices.json");
    await writeFile(target, "[]", { mode: 0o600 });
    await symlink(target, link);
    const store = createNodePairingDeviceStore(link);
    assert.throws(() => store.load());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
