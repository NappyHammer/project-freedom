/**
 * Project Freedom user-owned desktop runtime.
 *
 * This is a deliberately small, dependency-free HTTP host for the shared core.
 * It binds to loopback by default, requires bearer authentication for all
 * inference/model routes, and never enables hosted inference implicitly.
 */
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const MAX_BODY_BYTES = 1_048_576;
const DASHBOARD_DIR = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_HTML = readFileSync(path.join(DASHBOARD_DIR, "dashboard.html"), "utf8");
const DASHBOARD_CSS = readFileSync(path.join(DASHBOARD_DIR, "dashboard.css"), "utf8");
const DASHBOARD_JS = readFileSync(path.join(DASHBOARD_DIR, "dashboard.js"), "utf8");
const QR_JS = readFileSync(path.join(DASHBOARD_DIR, "qrcode.js"), "utf8");
const CONNECT_HTML = readFileSync(path.resolve(DASHBOARD_DIR, "../desktop-connect.html"), "utf8");
const CONNECT_JS = readFileSync(path.resolve(DASHBOARD_DIR, "../desktop-connect.js"), "utf8");
const TRUST_SESSION_JS = readFileSync(path.resolve(DASHBOARD_DIR, "../core/desktop-trust-session.js"), "utf8");
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function isLoopback(host) {
  const normalized = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized) || (isIP(normalized) === 4 && normalized.startsWith("127."));
}

function json(response, status, value, origin) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  };
  if (origin) {
    headers["access-control-allow-origin"] = origin;
    headers.vary = "Origin";
    headers["access-control-allow-headers"] = "authorization, content-type";
    headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
  }
  response.writeHead(status, headers);
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error("Request body exceeds the 1 MiB limit.");
        error.status = 413;
        reject(error);
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        const error = new Error("Request body must be valid JSON.");
        error.status = 400;
        reject(error);
      }
    });
    request.on("error", reject);
    request.on("aborted", () => reject(new Error("Request was aborted.")));
  });
}

function authorized(request, token) {
  const header = request.headers.authorization || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  const left = Buffer.from(supplied);
  const right = Buffer.from(token);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Create a local/user-hosted OpenAI-compatible inference adapter.
 * The endpoint is restricted to loopback to prevent arbitrary network access
 * and server-side request forgery. It is a user-hosted adapter, not a cloud
 * provider integration.
 */
export function createOpenAICompatibleLocalAdapter({
  id = "local.openai-compatible",
  endpoint = "http://127.0.0.1:11434/v1",
  model,
  timeoutMs = 120_000
} = {}) {
  if (typeof endpoint !== "string" || typeof model !== "string" || !model.trim()) {
    throw new TypeError("A local inference endpoint and model name are required.");
  }
  const base = new URL(endpoint);
  if (!["http:", "https:"].includes(base.protocol) || !isLoopback(base.hostname) ||
      base.username || base.password || base.search || base.hash) {
    throw new TypeError("Local inference endpoint must be an HTTP(S) loopback URL without credentials, query, or fragment.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300_000) {
    throw new TypeError("Model timeout must be between 1 and 300 seconds.");
  }
  const root = base.toString().replace(/\/$/, "");
  return {
    id,
    provider: "user-hosted OpenAI-compatible endpoint",
    execution: "user-hosted",
    tasks: ["text.generate"],
    async checkAvailability() {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 5000));
      try {
        const response = await fetch(root + "/models", { signal: controller.signal });
        return response.ok ? { available: true } : { available: false, reason: "Local model server is not ready." };
      } catch {
        return { available: false, reason: "Local model server could not be reached." };
      } finally {
        clearTimeout(timer);
      }
    },
    async generate(request, options = {}) {
      const controller = new AbortController();
      const abort = () => controller.abort(options.signal?.reason);
      options.signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error("Local model request timed out.")), timeoutMs);
      try {
        const response = await fetch(root + "/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: request.prompt }],
            stream: false
          }),
          signal: controller.signal
        });
        if (!response.ok) throw new Error(`Local model server returned HTTP ${response.status}.`);
        const data = await response.json();
        const text = data?.choices?.[0]?.message?.content;
        if (typeof text !== "string") throw new TypeError("Local model server returned an invalid chat response.");
        return { text, model: typeof data.model === "string" ? data.model : model };
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
      }
    }
  };
}

export function createDesktopRuntime({
  modelRuntime,
  capabilityRegistry,
  taskOrchestrator,
  pairingManager,
  grantedPermissions = [],
  host = "127.0.0.1",
  port = 0,
  token,
  allowRemote = false,
  allowedOrigins = [],
  connectAddresses = [],
  tlsOptions,
  maxConcurrentRequests = 4
} = {}) {
  if (!modelRuntime || typeof modelRuntime.generate !== "function" ||
      typeof modelRuntime.list !== "function") {
    throw new TypeError("Desktop runtime requires a configured model runtime registry.");
  }
  if (!isLoopback(host) && !(allowRemote === true && typeof token === "string" && token.length >= 32 &&
      tlsOptions && typeof tlsOptions === "object" && tlsOptions.key && tlsOptions.cert)) {
    throw new TypeError("Non-loopback binding requires allowRemote, HTTPS key/cert, and an explicit token of at least 32 characters.");
  }
  if (capabilityRegistry !== undefined && typeof capabilityRegistry.list !== "function") throw new TypeError("Capability registry must expose list().");
  if (taskOrchestrator !== undefined && typeof taskOrchestrator.run !== "function") throw new TypeError("Task orchestrator must expose run().");
  if (taskOrchestrator && !capabilityRegistry) throw new TypeError("Task orchestration requires a capability registry.");
  if (pairingManager !== undefined && typeof pairingManager.authenticate !== "function") {
    throw new TypeError("Pairing manager must expose authenticate().");
  }
  if (!Array.isArray(grantedPermissions) || grantedPermissions.some(value => typeof value !== "string")) throw new TypeError("Granted permissions must be an explicit string array.");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError("Invalid desktop runtime port.");
  if (!Array.isArray(allowedOrigins) || allowedOrigins.some(origin => typeof origin !== "string" || !/^https?:\/\//.test(origin))) {
    throw new TypeError("Allowed origins must be explicit HTTP(S) origins.");
  }
  if (!Number.isInteger(maxConcurrentRequests) || maxConcurrentRequests < 1 || maxConcurrentRequests > 16) {
    throw new TypeError("Concurrent request limit must be between 1 and 16.");
  }

  if (!Array.isArray(connectAddresses) || connectAddresses.some(address =>
      typeof address !== "string" || !isIP(address.replace(/^\[|\]$/g, "")))) {
    throw new TypeError("Desktop connection addresses must be valid IP addresses.");
  }
  const lanAddresses = [...new Set(connectAddresses.map(address => address.replace(/^\[|\]$/g, "")))];
  const authToken = token || randomBytes(32).toString("base64url");
  if (typeof authToken !== "string" || authToken.length < 32) {
    throw new TypeError("Runtime bearer token must contain at least 32 characters.");
  }
  const origins = new Set(allowedOrigins);
  const tlsEnabled = !!(tlsOptions && tlsOptions.key && tlsOptions.cert);
  const certificateFingerprint = tlsEnabled
    ? createHash("sha256").update(new X509Certificate(tlsOptions.cert).raw).digest("hex")
    : null;
  function authenticateRequest(request, requiredScope) {
    const header = request.headers.authorization || "";
    const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
    const left = Buffer.from(supplied);
    const right = Buffer.from(authToken);
    if (left.length === right.length && timingSafeEqual(left, right)) {
      return Object.freeze({ type: "desktop-owner", scopes: ["*"] });
    }
    if (!pairingManager || !requiredScope) return null;
    return pairingManager.authenticate(supplied, requiredScope);
  }
  let active = 0;
  let listening = false;

  const handler = async (request, response) => {
    const origin = request.headers.origin;
    // The bundled dashboard is served by this same host. Browsers send an
    // Origin header on its POST requests, so accept an exact same-origin
    // match without requiring an external CORS allowlist entry. Cross-origin
    // requests still require an explicit allowedOrigins entry.
    let sameOrigin = false;
    if (origin && request.headers.host) {
      try {
        sameOrigin = new URL(origin).origin === (tlsEnabled ? "https://" : "http://") + request.headers.host;
      } catch {
        sameOrigin = false;
      }
    }
    if (origin && !sameOrigin && !origins.has(origin)) {
      json(response, 403, { error: "Origin is not allowed." });
      return;
    }
    const corsOrigin = origin && origins.has(origin) ? origin : (sameOrigin ? origin : undefined);
    if (request.method === "OPTIONS") {
      if (!corsOrigin) return json(response, 403, { error: "Origin is not allowed." });
      response.writeHead(204, {
        "access-control-allow-origin": corsOrigin,
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-max-age": "600",
        vary: "Origin"
      });
      response.end();
      return;
    }

    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer"
      });
      response.end(DASHBOARD_HTML);
      return;
    }
    if (request.method === "GET" && (url.pathname === "/connect" || url.pathname === "/connect.html")) {
      if (!tlsEnabled) return json(response, 403, { error: "The iPhone pairing page requires HTTPS." });
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer"
      });
      response.end(CONNECT_HTML);
      return;
    }
    if (request.method === "GET" && url.pathname === "/desktop-connect.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(CONNECT_JS); return;
    }
    if (request.method === "GET" && url.pathname === "/core/desktop-trust-session.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(TRUST_SESSION_JS); return;
    }
    if (request.method === "GET" && url.pathname === "/qrcode.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(QR_JS); return;
    }
    if (request.method === "GET" && url.pathname === "/dashboard.css") {
      response.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(DASHBOARD_CSS); return;
    }
    if (request.method === "GET" && url.pathname === "/dashboard.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(DASHBOARD_JS); return;
    }
    if (request.method === "GET" && url.pathname === "/dashboard-config.js") {
      const fingerprint = certificateFingerprint ? "sha256:" + certificateFingerprint : "HTTPS is not configured";
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end("window.freedomCertificateFingerprint = " + JSON.stringify(fingerprint) + ";\n" +
        "window.freedomDesktopConnectAddresses = " + JSON.stringify(lanAddresses) + ";"); return;
    }
    if (request.method === "GET" && url.pathname === "/desktop-certificate.cer") {
      if (!tlsEnabled) return json(response, 404, { error: "HTTPS certificate is not configured." }, corsOrigin);
      const certificate = new X509Certificate(tlsOptions.cert);
      response.writeHead(200, {
        "content-type": "application/pkix-cert",
        "content-disposition": "attachment; filename=project-freedom-desktop.cer",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      response.end(certificate.raw);
      return;
    }
    if (request.method === "GET" && url.pathname === "/desktop-trust.mobileconfig") {
      if (!tlsEnabled) return json(response, 404, { error: "HTTPS certificate is not configured." }, corsOrigin);
      const certificate = new X509Certificate(tlsOptions.cert);
      if (!certificate.ca) return json(response, 503, { error: "Desktop certificate is not a trusted-root certificate. Restart the desktop host to regenerate it." }, corsOrigin);
      const id = createHash("sha256").update(certificate.raw).digest("hex");
      const makeUuid = suffix => {
        const value = createHash("sha256").update(id + suffix).digest("hex").slice(0, 32);
        return value.slice(0, 8) + "-" + value.slice(8, 12) + "-" + value.slice(12, 16) + "-" + value.slice(16, 20) + "-" + value.slice(20);
      };
      const rootUuid = makeUuid(":root");
      const profileUuid = makeUuid(":profile");
      const encoded = certificate.raw.toString("base64");
      const profile = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PayloadContent</key><array><dict>
<key>PayloadCertificateFileName</key><string>ProjectFreedomDesktop.cer</string>
<key>PayloadContent</key><data>${encoded}</data>
<key>PayloadDisplayName</key><string>Project Freedom Desktop Root</string>
<key>PayloadIdentifier</key><string>com.projectfreedom.desktop.root</string>
<key>PayloadType</key><string>com.apple.security.root</string>
<key>PayloadUUID</key><string>${rootUuid}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></array>
<key>PayloadDisplayName</key><string>Project Freedom Desktop Trust</string>
<key>PayloadIdentifier</key><string>com.projectfreedom.desktop.trust</string>
<key>PayloadOrganization</key><string>Project Freedom</string>
<key>PayloadRemovalDisallowed</key><false/>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadUUID</key><string>${profileUuid}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></plist>`;
      response.writeHead(200, {
        "content-type": "application/x-apple-aspen-config",
        "content-disposition": "attachment; filename=project-freedom-desktop-trust.mobileconfig",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...(corsOrigin ? { "access-control-allow-origin": corsOrigin, vary: "Origin" } : {})
      });
      response.end(profile);
      return;
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json(response, 200, { ok: true, runtime: "project-freedom-desktop" }, corsOrigin);
    }
    const pairingRoute = url.pathname.startsWith("/v1/pairing/");
    const isPairingRequest = request.method === "POST" && url.pathname === "/v1/pairing/request";
    const isPairingClaim = request.method === "POST" && url.pathname === "/v1/pairing/claim";
    const isIdentityRead = request.method === "GET" && url.pathname === "/v1/security/identity";
    const scopeByRoute = {
      "GET /v1/models": "models.list",
      "GET /v1/capabilities": "capabilities.list",
      "POST /v1/tasks": "capabilities.run",
      "POST /v1/chat": "chat.use"
    };
    const requiredScope = scopeByRoute[request.method + " " + url.pathname];
    if (pairingRoute && !tlsEnabled) return json(response, 403, { error: "Pairing requires HTTPS transport." }, corsOrigin);
    const publicPairingExchange = isPairingRequest || isPairingClaim || isIdentityRead;
    const requestPrincipal = publicPairingExchange
      ? null
      : authenticateRequest(request, requiredScope || (pairingRoute ? "pairing.admin" : null));
    if (!publicPairingExchange && !requestPrincipal) {
      return json(response, 401, { error: "Bearer authentication required for this route and permission scope." }, corsOrigin);
    }
    const requestGrantedPermissions = requestPrincipal?.type === "desktop-owner"
      ? grantedPermissions
      : (requestPrincipal?.scopes || []);

    if (request.method === "GET" && url.pathname === "/v1/security/identity") {
      if (!tlsEnabled) return json(response, 404, { error: "TLS identity is available only on HTTPS." }, corsOrigin);
      return json(response, 200, { transport: "https", certificateFingerprint: "sha256:" + certificateFingerprint }, corsOrigin);
    }

    if (request.method === "POST" && url.pathname === "/v1/pairing/session") {
      if (!pairingManager) return json(response, 404, { error: "Pairing is not configured." }, corsOrigin);
      if (!tlsEnabled) return json(response, 403, { error: "Pairing requires HTTPS transport." }, corsOrigin);
      const session = pairingManager.createSession();
      return json(response, 201, { sessionId: session.sessionId, code: session.code, expiresAt: session.expiresAt }, corsOrigin);
    }

    if (request.method === "POST" && url.pathname === "/v1/pairing/request") {
      if (!pairingManager) return json(response, 404, { error: "Pairing is not configured." }, corsOrigin);
      try {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["sessionId", "code", "deviceName", "deliverySecret"].includes(key))) return json(response, 400, { error: "Unsupported pairing fields." }, corsOrigin);
        const result = pairingManager.requestPairing(body);
        return json(response, 202, { requestId: result.requestId, deviceName: result.deviceName, status: "pending" }, corsOrigin);
      } catch (error) { return json(response, 400, { error: error instanceof Error ? error.message : "Pairing failed." }, corsOrigin); }
    }
    if (request.method === "POST" && url.pathname === "/v1/pairing/claim") {
      if (!pairingManager) return json(response, 404, { error: "Pairing is not configured." }, corsOrigin);
      try {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["requestId", "deliverySecret"].includes(key))) return json(response, 400, { error: "Unsupported claim fields." }, corsOrigin);
        const result = pairingManager.claimApprovedPairing(body);
        return json(response, 200, result, corsOrigin);
      } catch (error) { return json(response, 400, { error: error instanceof Error ? error.message : "Pairing claim failed." }, corsOrigin); }
    }
    if (request.method === "GET" && url.pathname === "/v1/pairing/requests") {
      if (!pairingManager) return json(response, 404, { error: "Pairing is not configured." }, corsOrigin);
      return json(response, 200, { requests: pairingManager.listPendingRequests() }, corsOrigin);
    }
    if (request.method === "GET" && url.pathname === "/v1/pairing/devices") {
      if (!pairingManager || typeof pairingManager.listDevices !== "function") return json(response, 404, { error: "Device management is not configured." }, corsOrigin);
      return json(response, 200, { devices: pairingManager.listDevices() }, corsOrigin);
    }
    if (request.method === "POST" && url.pathname.startsWith("/v1/pairing/devices/") && url.pathname.endsWith("/revoke")) {
      if (!pairingManager || typeof pairingManager.revoke !== "function") return json(response, 404, { error: "Device revocation is not configured." }, corsOrigin);
      let deviceId;
      try { deviceId = decodeURIComponent(url.pathname.slice("/v1/pairing/devices/".length, -"/revoke".length)); }
      catch { return json(response, 400, { error: "Invalid device ID." }, corsOrigin); }
      try {
        const revoked = pairingManager.revoke(deviceId);
        return json(response, revoked ? 200 : 404, { revoked }, corsOrigin);
      } catch (error) { return json(response, 400, { error: error instanceof Error ? error.message : "Device revocation failed." }, corsOrigin); }
    }
    if (request.method === "POST" && url.pathname.startsWith("/v1/pairing/requests/") && url.pathname.endsWith("/decision")) {
      if (!pairingManager) return json(response, 404, { error: "Pairing is not configured." }, corsOrigin);
      const requestId = url.pathname.slice("/v1/pairing/requests/".length, -"/decision".length);
      try {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["approved", "scopes"].includes(key))) return json(response, 400, { error: "Unsupported decision fields." }, corsOrigin);
        const decision = pairingManager.approveRequest({ requestId, ...body });
        return json(response, 200, decision.approved ? { approved: true, device: decision.device } : decision, corsOrigin);
      } catch (error) { return json(response, 400, { error: error instanceof Error ? error.message : "Pairing decision failed." }, corsOrigin); }
    }
    if (request.method === "GET" && url.pathname === "/v1/models") {
      return json(response, 200, { models: modelRuntime.list() }, corsOrigin);
    }
    if (request.method === "GET" && url.pathname === "/v1/capabilities") {
      if (!capabilityRegistry) return json(response, 404, { error: "Capability registry is not configured." }, corsOrigin);
      const capabilities = await Promise.all(capabilityRegistry.list().map(async capability => {
        const readiness = await capabilityRegistry.check({ id: capability.id, context: { grantedPermissions: requestGrantedPermissions } });
        return { ...capability, available: readiness.available, reason: readiness.reason || null, missingPermissions: readiness.missingPermissions || [] };
      }));
      return json(response, 200, { capabilities }, corsOrigin);
    }
    if (request.method === "POST" && url.pathname === "/v1/tasks") {
      if (!taskOrchestrator) return json(response, 404, { error: "Task orchestrator is not configured." }, corsOrigin);
      if (active >= maxConcurrentRequests) return json(response, 429, { error: "Desktop runtime is at its concurrent request limit." }, corsOrigin);
      active++;
      try {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(key => key !== "plan") || !Array.isArray(body.plan) ||
            body.plan.length < 1 || body.plan.length > 8) {
          return json(response, 400, { error: "Task request requires a plan containing 1 to 8 steps." }, corsOrigin);
        }
        const result = await taskOrchestrator.run({
          plan: body.plan,
          context: { grantedPermissions: requestGrantedPermissions }
        });
        return json(response, 200, result, corsOrigin);
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 400;
        return json(response, status, { error: error instanceof Error ? error.message : "Task request failed." }, corsOrigin);
      } finally {
        active--;
      }
    }
    if (request.method === "POST" && url.pathname === "/v1/chat") {
      if (active >= maxConcurrentRequests) {
        return json(response, 429, { error: "Desktop runtime is at its concurrent request limit." }, corsOrigin);
      }
      active++;
      try {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(key => !["prompt", "task"].includes(key)) ||
            typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 100_000 ||
            (body.task !== undefined && body.task !== "text.generate")) {
          return json(response, 400, { error: "Chat request requires a prompt up to 100,000 characters and supports text.generate only." }, corsOrigin);
        }
        const result = await modelRuntime.generate({
          task: "text.generate",
          prompt: body.prompt
        }, {
          allowHosted: false,
          preferredExecution: ["local", "user-hosted"]
        });
        return json(response, 200, {
          text: result.text,
          model: result.model,
          execution: result.execution,
          adapterId: result.adapterId
        }, corsOrigin);
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 503;
        return json(response, status, { error: status < 500 ? error.message : "Local model inference failed." }, corsOrigin);
      } finally {
        active--;
      }
    }
    return json(response, 404, { error: "Route not found." }, corsOrigin);
  };
  const server = tlsEnabled
    ? createHttpsServer({ key: tlsOptions.key, cert: tlsOptions.cert }, handler)
    : createServer(handler);

  return {
    get token() { return authToken; },
    get tlsEnabled() { return tlsEnabled; },
    get certificateFingerprint() { return certificateFingerprint ? "sha256:" + certificateFingerprint : null; },
    get listening() { return listening; },
    async start() {
      if (listening) return server.address();
      await new Promise((resolve, reject) => {
        const onError = error => { server.off("listening", onListen); reject(error); };
        const onListen = () => { server.off("error", onError); resolve(); };
        server.once("error", onError);
        server.once("listening", onListen);
        server.listen(port, host);
      });
      listening = true;
      return server.address();
    },
    async close() {
      if (!listening) return;
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      listening = false;
    }
  };
}
