import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { X509Certificate } from "node:crypto";
import { createSecureContext } from "node:tls";
import { ensureDesktopCertificate } from "./certificate-manager.js";

test("managed desktop certificate is generated privately, covers local hosts, and is reused", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "freedom-cert-"));
  try {
    const first = await ensureDesktopCertificate({ directory, additionalHosts: ["freedom-test.local"] });
    const keyInfo = await stat(path.join(directory, "desktop-key.pem"));
    const certInfo = await stat(path.join(directory, "desktop-cert.pem"));
    assert.equal(keyInfo.mode & 0o777, 0o600);
    assert.equal(certInfo.mode & 0o777, 0o644);
    const parsed = new X509Certificate(first.cert);
    assert.equal(parsed.ca, false);
    assert.ok(parsed.checkHost("freedom-test.local"));
    assert.ok(parsed.checkIP("127.0.0.1"));
    createSecureContext({ key: first.key, cert: first.cert });
    const second = await ensureDesktopCertificate({ directory, additionalHosts: ["freedom-test.local"] });
    assert.equal(second.fingerprint, first.fingerprint);
    assert.deepEqual(second.key, await readFile(path.join(directory, "desktop-key.pem")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("certificate manager refuses a symlinked certificate directory", async t => {
  if (process.platform === "win32") return t.skip("Windows symlink creation may require elevated privileges or Developer Mode.");
  const root = await mkdtemp(path.join(tmpdir(), "freedom-cert-link-"));
  const target = path.join(root, "target");
  const link = path.join(root, "certificates");
  try {
    await mkdir(target);
    await symlink(target, link, "dir");
    await assert.rejects(
      ensureDesktopCertificate({ directory: link }),
      /Certificate directory must be a real directory/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
