import { mkdir, lstat, readFile, chmod, rename, unlink, open } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { createSecureContext } from "node:tls";

function safeHosts(extra = []) {
  const candidates = new Set(["localhost", "127.0.0.1", "::1", hostname(), ...extra]);
  for (const values of Object.values(networkInterfaces())) {
    for (const entry of values || []) if (!entry.internal) candidates.add(entry.address.split("%")[0]);
  }
  return [...candidates].filter(value => {
    if (typeof value !== "string" || value.length > 253) return false;
    if (isIP(value)) return true;
    return /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(value) &&
      value.split(".").every(label => label.length > 0 && label.length <= 63);
  });
}

function certificateCovers(cert, hosts) {
  return hosts.every(host => isIP(host) ? cert.checkIP(host) !== undefined : cert.checkHost(host) !== undefined);
}

function runOpenSSL(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FREEDOM_OPENSSL_PATH || "openssl", args, { stdio: ["ignore", "ignore", "pipe"], shell: false });
    let stderr = "";
    child.stderr.on("data", chunk => { if (stderr.length < 4096) stderr += chunk.toString(); });
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.once("error", error => {
      clearTimeout(timer);
      reject(new Error("OpenSSL is required to create the desktop HTTPS certificate. Install OpenSSL and restart Project Freedom.", { cause: error }));
    });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error("OpenSSL could not create the desktop HTTPS certificate: " + stderr.trim().slice(0, 1000)));
    });
  });
}

async function regularFileOrMissing(file) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Certificate files must be regular, non-symlink files.");
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Create or reuse a private, self-signed desktop certificate. Its SAN covers
 * localhost and the machine's current network addresses so an iPhone can pin
 * the fingerprint while still validating the endpoint hostname.
 */
export async function ensureDesktopCertificate({ directory, additionalHosts = [], renewWithinDays = 30 } = {}) {
  if (typeof directory !== "string" || !directory.trim()) throw new TypeError("A private certificate directory is required.");
  if (!Number.isInteger(renewWithinDays) || renewWithinDays < 1 || renewWithinDays > 90) throw new TypeError("Certificate renewal window must be 1 to 90 days.");
  const hosts = safeHosts(additionalHosts);
  if (!hosts.length) throw new TypeError("No valid certificate host names were found.");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const directoryInfo = await lstat(directory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error("Certificate directory must be a real directory.");
  }
  await chmod(directory, 0o700);
  const keyPath = path.join(directory, "desktop-key.pem");
  const certPath = path.join(directory, "desktop-cert.pem");
  const hasKey = await regularFileOrMissing(keyPath);
  const hasCert = await regularFileOrMissing(certPath);

  if (hasKey && hasCert) {
    await chmod(keyPath, 0o600);
    await chmod(certPath, 0o644);
    const key = await readFile(keyPath);
    const cert = await readFile(certPath);
    try {
      const parsed = new X509Certificate(cert);
      const daysRemaining = (Date.parse(parsed.validTo) - Date.now()) / 86_400_000;
      createSecureContext({ key, cert });
      if (parsed.ca && daysRemaining > renewWithinDays && certificateCovers(parsed, hosts)) {
        const fingerprint = createHash("sha256").update(parsed.raw).digest("hex");
        return Object.freeze({ key, cert, fingerprint: "sha256:" + fingerprint, hosts });
      }
    } catch {
      // Invalid, mismatched, expired, or incomplete material is replaced below.
    }
  }

  const suffix = randomBytes(8).toString("hex");
  const tempKey = path.join(directory, ".desktop-key-" + suffix + ".pem");
  const tempCert = path.join(directory, ".desktop-cert-" + suffix + ".pem");
  const san = hosts.map(host => (isIP(host) ? "IP:" : "DNS:") + host).join(",");
  try {
    // Pre-create the key path with private permissions before OpenSSL writes it.
    const keyHandle = await open(tempKey, "wx", 0o600);
    await keyHandle.close();
    const certHandle = await open(tempCert, "wx", 0o600);
    await certHandle.close();
    await runOpenSSL([
      "req", "-x509", "-newkey", "rsa:3072", "-sha256", "-nodes",
      "-days", "397", "-keyout", tempKey, "-out", tempCert,
      "-subj", "/CN=Project Freedom Desktop",
      "-addext", "subjectAltName=" + san,
      "-addext", "basicConstraints=critical,CA:TRUE",
      "-addext", "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign,cRLSign",
      "-addext", "extendedKeyUsage=serverAuth"
    ]);
    await chmod(tempKey, 0o600);
    await chmod(tempCert, 0o644);
    const key = await readFile(tempKey);
    const cert = await readFile(tempCert);
    const parsed = new X509Certificate(cert);
    createSecureContext({ key, cert });
    if (!certificateCovers(parsed, hosts)) throw new Error("Generated certificate does not cover all selected desktop addresses.");
    await rename(tempKey, keyPath);
    await rename(tempCert, certPath);
    await chmod(keyPath, 0o600);
    await chmod(certPath, 0o644);
    return Object.freeze({
      key, cert,
      fingerprint: "sha256:" + createHash("sha256").update(parsed.raw).digest("hex"),
      hosts
    });
  } catch (error) {
    await Promise.all([unlink(tempKey).catch(() => {}), unlink(tempCert).catch(() => {})]);
    throw error;
  }
}
