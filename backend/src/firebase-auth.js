/**
 * Firebase Authentication ID-token verification for per-user Worker isolation.
 * Tokens are verified against Google's published Secure Token JWKS; never trust
 * a UID, email, or Firebase claim supplied separately by the browser.
 */
let jwksCache = null;
let lastUnknownKidRefresh = 0;
const UNKNOWN_KID_REFRESH_COOLDOWN_MS = 30 * 1000;
const JWKS_CACHE_MS = 5 * 60 * 1000;
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Malformed JWT segment.");
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}
function decodeJsonSegment(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

async function getJwks(fetcher, now, force = false) {
  if (!force && jwksCache && jwksCache.expiresAt > now) return jwksCache.keys;
  const response = await fetcher(JWKS_URL, { headers: { accept: "application/json" }, redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error("Unable to retrieve Firebase signing keys.");
  const body = await response.json();
  if (!body || !Array.isArray(body.keys)) throw new Error("Invalid Firebase signing-key response.");
  jwksCache = { keys: body.keys, expiresAt: now + JWKS_CACHE_MS };
  return body.keys;
}

export async function verifyFirebaseIdToken(token, { projectId, fetcher = fetch, now = Date.now() } = {}) {
  try {
    if (typeof projectId !== "string" || !/^[a-z0-9][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) ||
        typeof token !== "string" || token.length > 16_384) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = decodeJsonSegment(parts[0]);
    const claims = decodeJsonSegment(parts[1]);
    if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) return null;
    if (!claims || claims.iss !== "https://securetoken.google.com/" + projectId ||
        claims.aud !== projectId || typeof claims.sub !== "string" || !claims.sub ||
        claims.sub.length > 128 || claims.user_id !== claims.sub || claims.email_verified !== true) return null;
    if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= now ||
        !Number.isFinite(claims.iat) || claims.iat * 1000 > now + 60_000 ||
        !Number.isFinite(claims.auth_time) || claims.auth_time * 1000 > now + 60_000 ||
        claims.exp <= claims.iat || claims.auth_time > claims.iat) return null;
    if (claims.exp - claims.iat > 3600 + 60) return null;
    const provider = claims.firebase?.sign_in_provider;
    if (!["password", "google.com", "apple.com", "github.com", "microsoft.com"].includes(provider)) return null;
    const keys = await getJwks(fetcher, now);
    let jwk = keys.find(key => key && key.kid === header.kid && key.kty === "RSA" &&
      key.use !== "enc" && (key.alg === undefined || key.alg === "RS256") &&
      (!Array.isArray(key.key_ops) || key.key_ops.includes("verify")));
    if (!jwk && (now < lastUnknownKidRefresh || now - lastUnknownKidRefresh >= UNKNOWN_KID_REFRESH_COOLDOWN_MS)) {
      lastUnknownKidRefresh = now;
      const refreshed = await getJwks(fetcher, now, true);
      jwk = refreshed.find(key => key && key.kid === header.kid && key.kty === "RSA" &&
        key.use !== "enc" && (key.alg === undefined || key.alg === "RS256") &&
        (!Array.isArray(key.key_ops) || key.key_ops.includes("verify")));
    }
    if (!jwk) return null;
    const publicKey = await crypto.subtle.importKey("jwk", jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey,
      decodeBase64Url(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!valid) return null;
    return { userId: claims.sub, email: typeof claims.email === "string" ? claims.email : null, issuer: claims.iss };
  } catch {
    return null;
  }
}
