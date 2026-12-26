import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const DEFAULT_SESSION_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REQUEST_TTL_MS = 2 * 60 * 1000;
const MAX_PENDING_REQUESTS = 16;
const MAX_CODE_ATTEMPTS = 5;
const ALLOWED_SCOPES = new Set([
  "chat.use",
  "models.list",
  "memory.notes.read",
  "memory.notes.write",
  "capabilities.list",
  "capabilities.run",
  "agent.tasks.run",
  "development.inspect",
  "development.patch",
  "development.verify",
  "development.cycle"
]);

function digest(value) {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeDigestEqual(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

function boundedText(value, name, max = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError(`${name} must be a non-empty string of at most ${max} characters.`);
  }
  return value.trim();
}

/**
 * In-memory pairing authority for an explicitly user-operated desktop host.
 *
 * The caller must deliver all pairing traffic over authenticated HTTPS with a
 * separately verified/pinned server identity. This manager does not create
 * TLS, persist credentials, or implement a mobile transport.
 */
export function createPairingManager({
  now = Date.now,
  sessionTtlMs = DEFAULT_SESSION_TTL_MS,
  requestTtlMs = DEFAULT_REQUEST_TTL_MS,
  maxPendingRequests = MAX_PENDING_REQUESTS,
  deviceStore
} = {}) {
  if (typeof now !== "function") throw new TypeError("Clock must be a function.");
  if (!Number.isInteger(sessionTtlMs) || sessionTtlMs < 30_000 || sessionTtlMs > 15 * 60_000) {
    throw new TypeError("Pairing session lifetime must be 30 seconds to 15 minutes.");
  }
  if (!Number.isInteger(requestTtlMs) || requestTtlMs < 15_000 || requestTtlMs > sessionTtlMs) {
    throw new TypeError("Pairing request lifetime must be 15 seconds to the session lifetime.");
  }
  if (!Number.isInteger(maxPendingRequests) || maxPendingRequests < 1 || maxPendingRequests > 64) {
    throw new TypeError("Pending pairing request limit must be between 1 and 64.");
  }

  const sessions = new Map();
  const requests = new Map();
  if (deviceStore !== undefined && (!deviceStore || typeof deviceStore.load !== "function" || typeof deviceStore.save !== "function")) {
    throw new TypeError("Device store must expose load() and save().");
  }
  const devices = new Map();
  if (deviceStore) {
    const records = deviceStore.load();
    if (!Array.isArray(records) || records.length > 256) throw new TypeError("Device store returned invalid records.");
    for (const record of records) {
      if (!record || typeof record.id !== "string" || typeof record.name !== "string" ||
          typeof record.tokenDigest !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(record.tokenDigest) ||
          !Array.isArray(record.scopes) || record.scopes.some(scope => !ALLOWED_SCOPES.has(scope)) ||
          !Number.isFinite(record.createdAt) ||
          !(record.revokedAt === null || Number.isFinite(record.revokedAt))) {
        throw new TypeError("Device store contains an invalid pairing record.");
      }
      devices.set(record.id, {
        id: record.id,
        name: record.name,
        tokenDigest: Buffer.from(record.tokenDigest, "base64url"),
        scopes: new Set(record.scopes),
        createdAt: record.createdAt,
        revokedAt: record.revokedAt
      });
    }
  }

  function persistDevices() {
    if (!deviceStore) return;
    deviceStore.save([...devices.values()].map(device => ({
      id: device.id,
      name: device.name,
      tokenDigest: device.tokenDigest.toString("base64url"),
      scopes: [...device.scopes],
      createdAt: device.createdAt,
      revokedAt: device.revokedAt
    })));
  }

  function prune() {
    const time = now();
    for (const [id, session] of sessions) if (session.expiresAt <= time || session.consumed) sessions.delete(id);
    for (const [id, request] of requests) if (request.expiresAt <= time || request.status === "claimed") requests.delete(id);
  }

  function createSession() {
    prune();
    const id = randomBytes(16).toString("base64url");
    const code = randomBytes(16).toString("base64url");
    const createdAt = now();
    sessions.set(id, {
      codeDigest: digest(code),
      expiresAt: createdAt + sessionTtlMs,
      attempts: 0,
      consumed: false
    });
    return Object.freeze({
      sessionId: id,
      code,
      expiresAt: createdAt + sessionTtlMs
    });
  }

  function requestPairing({ sessionId, code, deviceName, deliverySecret }) {
    prune();
    const session = sessions.get(boundedText(sessionId, "Session ID", 64));
    if (!session || session.consumed || session.expiresAt <= now()) {
      throw new Error("Pairing session is unavailable or expired.");
    }
    if (session.attempts >= MAX_CODE_ATTEMPTS) {
      session.consumed = true;
      throw new Error("Pairing session has exceeded its code-attempt limit.");
    }
    const supplied = digest(boundedText(code, "Pairing code", 64));
    session.attempts++;
    if (!safeDigestEqual(supplied, session.codeDigest)) {
      if (session.attempts >= MAX_CODE_ATTEMPTS) session.consumed = true;
      throw new Error("Pairing code is invalid.");
    }
    session.consumed = true;
    if (requests.size >= maxPendingRequests) throw new Error("Too many pending pairing requests.");
    const secret = boundedText(deliverySecret, "Delivery secret", 64);
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new TypeError("Delivery secret must be 32 bytes encoded as base64url.");
    const id = randomBytes(16).toString("base64url");
    const name = boundedText(deviceName, "Device name", 80);
    requests.set(id, {
      id,
      name,
      deliverySecretDigest: digest(secret),
      createdAt: now(),
      expiresAt: now() + requestTtlMs,
      status: "pending"
    });
    return Object.freeze({ requestId: id, deviceName: name });
  }

  function approveRequest({ requestId, approved, scopes = [] }) {
    prune();
    const request = requests.get(boundedText(requestId, "Request ID", 64));
    if (!request || request.status !== "pending") throw new Error("Pairing request is unavailable or expired.");
    if (typeof approved !== "boolean") throw new TypeError("An explicit approval decision is required.");
    request.status = approved ? "approved" : "rejected";
    if (!approved) return Object.freeze({ approved: false });
    if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > ALLOWED_SCOPES.size ||
        scopes.some(scope => typeof scope !== "string" || !ALLOWED_SCOPES.has(scope)) ||
        new Set(scopes).size !== scopes.length) {
      request.status = "pending";
      throw new TypeError("Pairing scopes contain an unsupported or duplicate permission.");
    }
    const token = randomBytes(32).toString("base64url");
    const deviceId = randomBytes(16).toString("base64url");
    devices.set(deviceId, {
      id: deviceId,
      name: request.name,
      tokenDigest: digest(token),
      scopes: new Set(scopes),
      createdAt: now(),
      revokedAt: null
    });
    try {
      persistDevices();
    } catch (error) {
      devices.delete(deviceId);
      request.status = "pending";
      throw error;
    }
    request.token = token;
    request.device = Object.freeze({ id: deviceId, name: request.name, scopes: [...scopes], createdAt: now() });
    return Object.freeze({
      approved: true,
      device: Object.freeze({
        id: deviceId,
        name: request.name,
        scopes: [...scopes],
        createdAt: now()
      }),
      token
    });
  }

  function claimApprovedPairing({ requestId, deliverySecret }) {
    prune();
    const request = requests.get(boundedText(requestId, "Request ID", 64));
    if (!request) throw new Error("Pairing request is unavailable or expired.");
    const secret = boundedText(deliverySecret, "Delivery secret", 64);
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret) || !safeDigestEqual(digest(secret), request.deliverySecretDigest)) {
      throw new Error("Pairing delivery proof is invalid.");
    }
    if (request.status === "pending") return Object.freeze({ status: "pending" });
    if (request.status === "rejected") { request.status = "claimed"; return Object.freeze({ status: "rejected" }); }
    if (request.status !== "approved" || typeof request.token !== "string" || !request.device) throw new Error("Pairing credential is unavailable.");
    const result = Object.freeze({ status: "approved", device: request.device, token: request.token });
    request.token = null;
    request.status = "claimed";
    return result;
  }
  function authenticate(token, requiredScope) {
    if (typeof token !== "string" || token.length < 32) return null;
    const supplied = digest(token);
    for (const device of devices.values()) {
      if (device.revokedAt !== null || !safeDigestEqual(supplied, device.tokenDigest)) continue;
      if (requiredScope && !device.scopes.has(requiredScope)) return null;
      return Object.freeze({
        id: device.id,
        name: device.name,
        scopes: [...device.scopes]
      });
    }
    return null;
  }

  function revoke(deviceId) {
    const device = devices.get(boundedText(deviceId, "Device ID", 64));
    if (!device || device.revokedAt !== null) return false;
    const previousDigest = device.tokenDigest;
    device.revokedAt = now();
    device.tokenDigest = randomBytes(32);
    try {
      persistDevices();
    } catch (error) {
      device.revokedAt = null;
      device.tokenDigest = previousDigest;
      throw error;
    }
    return true;
  }

  function listPendingRequests() {
    prune();
    return [...requests.values()].filter(request => request.status === "pending").map(request => Object.freeze({ id: request.id, name: request.name, createdAt: request.createdAt, expiresAt: request.expiresAt }));
  }

  function listDevices() {
    return [...devices.values()].map(device => Object.freeze({
      id: device.id,
      name: device.name,
      scopes: [...device.scopes],
      createdAt: device.createdAt,
      revokedAt: device.revokedAt
    }));
  }

  return Object.freeze({ createSession, requestPairing, approveRequest, claimApprovedPairing, authenticate, revoke, listDevices, listPendingRequests });
}
