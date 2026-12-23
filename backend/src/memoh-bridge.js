import { decryptSecret, encryptSecret } from "./secret-vault.js";

async function readResponseLimited(response, maxBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("Memoh response exceeded the configured size limit.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function parseJson(text, message) {
  try { return JSON.parse(text); }
  catch { throw new Error(message); }
}

export function normalizeMemohBaseUrl(value, allowedOrigins) {
  if (typeof value !== "string" || value.length > 2048 || !Array.isArray(allowedOrigins)) {
    throw new TypeError("Memoh server address is invalid.");
  }
  let url;
  try { url = new URL(value); }
  catch { throw new TypeError("Memoh server address is invalid."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      (url.port && url.port !== "443") || url.origin === "null") {
    throw new TypeError("Memoh server must be an allowlisted HTTPS URL without credentials, query, or fragment.");
  }
  const allowed = allowedOrigins.map(origin => {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "https:" || parsed.origin !== origin || parsed.pathname !== "/" ||
          parsed.search || parsed.hash || parsed.username || parsed.password) return null;
      return parsed.origin;
    } catch { return null; }
  }).filter(Boolean);
  if (!allowed.includes(url.origin)) throw new TypeError("This Memoh server origin is not allowlisted by the administrator.");
  let decodedPath;
  try { decodedPath = decodeURIComponent(url.pathname); }
  catch { throw new TypeError("Memoh server path is invalid."); }
  if (decodedPath.split("/").some(segment => segment === "." || segment === ".." || segment.includes("\\"))) {
    throw new TypeError("Memoh server path is invalid.");
  }
  const path = url.pathname.replace(/\/+$/, "");
  return url.origin + path;
}

export async function connectMemohAccount({
  baseUrl,
  username,
  password,
  userId,
  allowedOrigins,
  encryptionKey,
  fetcher = fetch,
  now = Date.now()
}) {
  const normalizedBase = normalizeMemohBaseUrl(baseUrl, allowedOrigins);
  if (typeof username !== "string" || !username.trim() || username.length > 256 ||
      typeof password !== "string" || !password || password.length > 1024) {
    throw new TypeError("Memoh username or password is invalid.");
  }
  if (typeof userId !== "string" || !userId || userId.length > 256) {
    throw new TypeError("Authenticated user identity is required.");
  }
  if (typeof encryptionKey !== "string" || !encryptionKey) {
    throw new Error("Server-side Memoh encryption is not configured.");
  }

  const response = await fetcher(normalizedBase + "/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ username: username.trim(), password }),
    redirect: "error",
    cache: "no-store"
  });
  if (!response.ok) throw new Error("Memoh sign-in failed. Check the account and server configuration.");
  const raw = await readResponseLimited(response, 32_768);
  const data = parseJson(raw, "Memoh returned an invalid sign-in response.");
  if (!data || typeof data.access_token !== "string" || !data.access_token ||
      data.access_token.length > 8192) {
    throw new Error("Memoh did not return a valid access token.");
  }

  const envelope = await encryptSecret(data.access_token, encryptionKey, "memoh:" + userId);
  return {
    baseUrl: normalizedBase,
    connectedAt: new Date(now).toISOString(),
    envelope
  };
}

export async function listMemohBots({ credential, userId, encryptionKey, fetcher = fetch }) {
  if (!credential || typeof credential.baseUrl !== "string" || !credential.envelope) {
    throw new Error("No server-side Memoh connection is stored for this account.");
  }
  const token = await decryptSecret(credential.envelope, encryptionKey, "memoh:" + userId);
  const response = await fetcher(credential.baseUrl + "/bots", {
    method: "GET",
    headers: { authorization: "Bearer " + token, accept: "application/json" },
    redirect: "error",
    cache: "no-store"
  });
  if (!response.ok) throw new Error(response.status === 401
    ? "The saved Memoh session has expired. Reconnect the account."
    : "Memoh bot discovery failed.");
  const raw = await readResponseLimited(response, 128_000);
  return parseJson(raw, "Memoh returned an invalid bot list.");
}
