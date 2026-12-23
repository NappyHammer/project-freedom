/**
 * Cloudflare Access JWT verification for per-user Worker isolation.
 * The Access JWT is injected by Cloudflare at the protected API origin; never
 * accept a user ID or email supplied in an ordinary request field/header.
 */
let jwksCache = null;
let lastUnknownKidRefresh = 0;
let lastSignatureRefresh = 0;
const JWKS_CACHE_MS = 5 * 60 * 1000;
const UNKNOWN_KID_REFRESH_COOLDOWN_MS = 30 * 1000;

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("Malformed JWT segment.");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function decodeJsonSegment(value) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value)));
}

function validTeamDomain(value) {
  return typeof value === "string" &&
    /^[a-z0-9-]+\.cloudflareaccess\.com$/i.test(value);
}

async function getJwks(teamDomain, fetcher, now, forceRefresh = false) {
  if (!forceRefresh && jwksCache && jwksCache.teamDomain === teamDomain && jwksCache.expiresAt > now) {
    return jwksCache.keys;
  }
  const response = await fetcher(`https://${teamDomain}/cdn-cgi/access/certs`, {
    headers: { accept: "application/json" },
    redirect: "error",
    cache: "no-store"
  });
  if (!response.ok) throw new Error("Unable to retrieve Access signing keys.");
  const body = await response.json();
  if (!body || !Array.isArray(body.keys)) throw new Error("Invalid Access signing-key response.");
  jwksCache = { teamDomain, keys: body.keys, expiresAt: now + JWKS_CACHE_MS };
  return body.keys;
}

export async function verifyCloudflareAccessJwt(
  token,
  { teamDomain, audience, fetcher = fetch, now = Date.now() } = {}
) {
  try {
    if (!validTeamDomain(teamDomain) || typeof audience !== "string" || !audience ||
        typeof token !== "string" || token.length > 16_384) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = decodeJsonSegment(parts[0]);
    const claims = decodeJsonSegment(parts[1]);
    if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || header.kid.length > 256) return null;
    if (!claims || claims.iss !== `https://${teamDomain}` ||
        typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 256) return null;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(audience)) return null;
    if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= now) return null;
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf * 1000 > now)) return null;

    let keys = await getJwks(teamDomain, fetcher, now);
    let jwk = keys.find(key => key && key.kid === header.kid && key.kty === "RSA" && key.use !== "enc" && (key.alg === undefined || key.alg === "RS256") && (!Array.isArray(key.key_ops) || key.key_ops.includes("verify")));
    // A new kid can indicate a legitimate Access key rotation. Refresh once,
    // then fail closed if the signing key is still unknown.
    if (!jwk && now - lastUnknownKidRefresh >= UNKNOWN_KID_REFRESH_COOLDOWN_MS) {
      lastUnknownKidRefresh = now;
      keys = await getJwks(teamDomain, fetcher, now, true);
      jwk = keys.find(key => key && key.kid === header.kid && key.kty === "RSA" && key.use !== "enc" && (key.alg === undefined || key.alg === "RS256") && (!Array.isArray(key.key_ops) || key.key_ops.includes("verify")));
    }
    if (!jwk) return null;
    const signature = decodeBase64Url(parts[2]);
    const signedBytes = new TextEncoder().encode(parts[0] + "." + parts[1]);
    async function verifyWithKey(candidate) {
      const publicKey = await crypto.subtle.importKey(
        "jwk",
        candidate,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
      return crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, signedBytes);
    }
    let verified = await verifyWithKey(jwk);
    // A provider may rotate key material while retaining a kid. Refresh once
    // on signature failure, with a separate cooldown to limit forced fetches.
    if (!verified && now - lastSignatureRefresh >= UNKNOWN_KID_REFRESH_COOLDOWN_MS) {
      lastSignatureRefresh = now;
      const refreshedKeys = await getJwks(teamDomain, fetcher, now, true);
      const refreshedJwk = refreshedKeys.find(key => key && key.kid === header.kid &&
        key.kty === "RSA" && key.use !== "enc" &&
        (key.alg === undefined || key.alg === "RS256") &&
        (!Array.isArray(key.key_ops) || key.key_ops.includes("verify")));
      if (refreshedJwk) verified = await verifyWithKey(refreshedJwk);
    }
    if (!verified) return null;
    return {
      userId: claims.sub,
      email: typeof claims.email === "string" ? claims.email : null,
      issuer: claims.iss
    };
  } catch {
    return null;
  }
}
