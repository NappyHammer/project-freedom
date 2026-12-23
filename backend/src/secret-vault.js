/**
 * AES-256-GCM envelope encryption for server-side provider access tokens.
 * Store only the returned envelope in Durable Object storage. Never persist
 * provider passwords. The key must be supplied as a base64 Worker secret.
 */
function decodeBase64(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new TypeError("Encryption key must be standard base64.");
  }
  const binary = atob(value);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("Malformed encrypted secret.");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function importAesKey(base64Key) {
  const raw = decodeBase64(base64Key);
  if (raw.byteLength !== 32) throw new TypeError("Encryption key must be exactly 32 bytes.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function associatedData(context) {
  if (typeof context !== "string" || !context || context.length > 512) {
    throw new TypeError("Secret encryption context is invalid.");
  }
  return new TextEncoder().encode("project-freedom:v1:" + context);
}

export async function encryptSecret(plaintext, base64Key, context) {
  if (typeof plaintext !== "string" || !plaintext || plaintext.length > 32_768) {
    throw new TypeError("Secret value is invalid.");
  }
  const key = await importAesKey(base64Key);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: associatedData(context), tagLength: 128 },
    key,
    new TextEncoder().encode(plaintext)
  );
  return {
    version: 1,
    algorithm: "A256GCM",
    iv: encodeBase64Url(iv),
    ciphertext: encodeBase64Url(new Uint8Array(ciphertext))
  };
}

export async function decryptSecret(envelope, base64Key, context) {
  if (!envelope || typeof envelope !== "object" || envelope.version !== 1 ||
      envelope.algorithm !== "A256GCM" || typeof envelope.iv !== "string" ||
      typeof envelope.ciphertext !== "string") {
    throw new TypeError("Encrypted secret envelope is invalid.");
  }
  const iv = decodeBase64Url(envelope.iv);
  if (iv.byteLength !== 12) throw new TypeError("Encrypted secret IV is invalid.");
  const ciphertext = decodeBase64Url(envelope.ciphertext);
  const key = await importAesKey(base64Key);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: associatedData(context), tagLength: 128 },
    key,
    ciphertext
  );
  return new TextDecoder().decode(plaintext);
}
