/**
 * GitHub Actions OIDC authentication for the isolated code-candidate runner.
 * Only the exact repository workflow on main may claim or complete candidates.
 * No shared bearer secret or repository credential is stored in the Worker.
 */
let cachedKeys = null;
let keysExpiresAt = 0;

function decodePart(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Invalid JWT segment.");
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}
function decodeJson(value) {
  return JSON.parse(new TextDecoder().decode(decodePart(value)));
}
async function signingKeys(fetcher, now, forceRefresh = false) {
  if (!forceRefresh && cachedKeys && keysExpiresAt > now) return cachedKeys;
  const response = await fetcher("https://token.actions.githubusercontent.com/.well-known/jwks", {
    headers: { accept: "application/json" }, redirect: "error", cache: "no-store"
  });
  if (!response.ok) throw new Error("GitHub Actions signing keys unavailable.");
  const body = await response.json();
  if (!Array.isArray(body?.keys)) throw new Error("Invalid GitHub Actions signing keys.");
  cachedKeys = body.keys;
  keysExpiresAt = now + 5 * 60 * 1000;
  return cachedKeys;
}
export async function verifyFreedomRunnerToken(token, { fetcher = fetch, now = Date.now() } = {}) {
  try {
    if (typeof token !== "string" || token.length > 16_384) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = decodeJson(parts[0]);
    const claims = decodeJson(parts[1]);
    const audiences = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
    if (header?.alg !== "RS256" || typeof header.kid !== "string" ||
        claims?.iss !== "https://token.actions.githubusercontent.com" ||
        claims.repository !== "NappyHammer/project-freedom" ||
        !(/^(?:\d+)$/.test(typeof claims.run_id === "string" ? claims.run_id : Number.isSafeInteger(claims.run_id) ? String(claims.run_id) : "")) ||
        String(claims.repository_id) !== "1507473486" ||
        String(claims.repository_owner_id) !== "372244906" ||
        claims.ref !== "refs/heads/main" ||
        claims.workflow_ref !== "NappyHammer/project-freedom/.github/workflows/code-patch-queue.yml@refs/heads/main" ||
        !["schedule", "workflow_dispatch", "push"].includes(claims.event_name) ||
        !audiences.includes("project-freedom-patch-queue") ||
        typeof claims.jti !== "string" || !claims.jti || claims.jti.length > 256 ||
        !Number.isFinite(claims.exp) || claims.exp * 1000 <= now ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf * 1000 > now + 60_000)) ||
        (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat * 1000 > now + 60_000 || now - claims.iat * 1000 > 10 * 60_000))) return null;
    let keys = await signingKeys(fetcher, now);
    let jwk = keys.find(key => key?.kid === header.kid && key.kty === "RSA" &&
      key.use !== "enc" && (key.alg === undefined || key.alg === "RS256") &&
      (!Array.isArray(key.key_ops) || key.key_ops.includes("verify")));
    if (!jwk) {
      keys = await signingKeys(fetcher, now, true);
      jwk = keys.find(key => key?.kid === header.kid && key.kty === "RSA" &&
        key.use !== "enc" && (key.alg === undefined || key.alg === "RS256") &&
        (!Array.isArray(key.key_ops) || key.key_ops.includes("verify")));
    }
    if (!jwk) return null;
    const publicKey = await crypto.subtle.importKey("jwk", jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const signature = decodePart(parts[2]);
    const signed = new TextEncoder().encode(parts[0] + "." + parts[1]);
    if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, signed)) return null;
    return { repository: claims.repository, runId: String(claims.run_id || ""), eventName: claims.event_name, jti: claims.jti, expiresAt: claims.exp * 1000 };
  } catch {
    return null;
  }
}
