import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyFirebaseIdToken } from "./firebase-auth.js";

const projectId = "freedom-test-12345";
const now = 1_800_000_000_000;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "firebase-test-key", alg: "RS256", use: "sig", key_ops: ["verify"] };
function token(overrides = {}, headerOverrides = {}) {
  const header = { alg: "RS256", typ: "JWT", kid: "firebase-test-key", ...headerOverrides };
  const claims = {
    iss: "https://securetoken.google.com/" + projectId, aud: projectId,
    sub: "firebase-user-123", user_id: "firebase-user-123",
    iat: Math.floor(now / 1000) - 10, exp: Math.floor(now / 1000) + 3500,
    auth_time: Math.floor(now / 1000) - 20, email: "user@example.test", email_verified: true,
    firebase: { sign_in_provider: "password" }, ...overrides
  };
  const enc = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = enc(header) + "." + enc(claims);
  return input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
}
const fetcher = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });

test("accepts a correctly signed Firebase ID token and returns its verified UID", async () => {
  const principal = await verifyFirebaseIdToken(token(), { projectId, fetcher, now });
  assert.equal(principal.userId, "firebase-user-123");
  assert.equal(principal.email, "user@example.test");
});

test("rejects a token for a different Firebase project", async () => {
  assert.equal(await verifyFirebaseIdToken(token(), { projectId: "another-project-123", fetcher, now }), null);
});

test("rejects expired, unverified, malformed, and unsupported-provider tokens", async () => {
  assert.equal(await verifyFirebaseIdToken(token({ email_verified: false }), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token({ exp: Math.floor(now / 1000) - 1 }), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken("not.a.jwt", { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token({ firebase: { sign_in_provider: "anonymous" } }), { projectId, fetcher, now }), null);
});

test("rejects a forged signature", async () => {
  const parts = token().split(".");
  parts[2] = Buffer.alloc(256).toString("base64url");
  assert.equal(await verifyFirebaseIdToken(parts.join("."), { projectId, fetcher, now }), null);
});

test("rejects internally inconsistent Firebase token time claims", async () => {
  const issuedAt = Math.floor(now / 1000) - 10;
  // Keep exp in the future while making it earlier than a slightly future iat;
  // otherwise the ordinary expiration check would reject this token first.
  const futureIssuedAt = Math.floor(now / 1000) + 30;
  assert.equal(await verifyFirebaseIdToken(token({ iat: futureIssuedAt, exp: futureIssuedAt - 1 }), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token({ auth_time: issuedAt + 1 }), { projectId, fetcher, now }), null);
});

test("rejects mismatched or missing Firebase subject and user identity claims", async () => {
  assert.equal(await verifyFirebaseIdToken(token({ user_id: "different-user" }), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token({ sub: "" }), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token({ user_id: undefined }), { projectId, fetcher, now }), null);
});

test("rejects token lifetimes and issue times outside Firebase bounds", async () => {
  const issuedAt = Math.floor(now / 1000) - 10;
  assert.equal(await verifyFirebaseIdToken(token({ iat: issuedAt, exp: issuedAt }), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token({ iat: issuedAt, exp: issuedAt + 3661 }), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token({
    iat: Math.floor(now / 1000) + 61,
    exp: Math.floor(now / 1000) + 3500
  }), { projectId, fetcher, now }), null);
});

test("rejects malformed JWT headers and non-RS256 signing algorithms", async () => {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = JSON.parse(Buffer.from(token().split(".")[1], "base64url").toString("utf8"));
  for (const header of [
    { alg: "none", typ: "JWT", kid: "firebase-test-key" },
    { alg: "HS256", typ: "JWT", kid: "firebase-test-key" },
    { alg: "RS256", typ: "JWT", kid: "" }
  ]) {
    const input = encode(header) + "." + encode(claims);
    const signed = input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
    assert.equal(await verifyFirebaseIdToken(signed, { projectId, fetcher, now }), null);
  }
});

test("rejects oversized tokens and malformed Firebase project IDs", async () => {
  assert.equal(await verifyFirebaseIdToken("a".repeat(16_385), { projectId, fetcher, now }), null);
  assert.equal(await verifyFirebaseIdToken(token(), { projectId: "INVALID_PROJECT_ID", fetcher, now }), null);
});


test("refreshes expired Firebase signing keys and accepts a rotated key ID", async () => {
  const rotatedJwk = { ...jwk, kid: "firebase-rotated-key" };
  let fetchCount = 0;
  const rotatedFetcher = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ keys: [rotatedJwk] }), { status: 200 });
  };
  const principal = await verifyFirebaseIdToken(
    token({}, { kid: "firebase-rotated-key" }),
    { projectId, fetcher: rotatedFetcher, now: now + 600_000 }
  );
  assert.equal(principal.userId, "firebase-user-123");
  assert.equal(fetchCount, 1);
});

test("rejects Firebase signing keys that are not permitted for verification", async () => {
  const signingOnlyJwk = { ...jwk, kid: "firebase-signing-only", key_ops: ["sign"] };
  const signingOnlyFetcher = async () => new Response(JSON.stringify({ keys: [signingOnlyJwk] }), { status: 200 });
  assert.equal(await verifyFirebaseIdToken(
    token({}, { kid: "firebase-signing-only" }),
    { projectId, fetcher: signingOnlyFetcher, now: now + 660_000 }
  ), null);
});

test("fails closed when Firebase signing keys cannot be retrieved", async () => {
  const unavailableFetcher = async () => new Response("unavailable", { status: 503 });
  assert.equal(await verifyFirebaseIdToken(token(), {
    projectId, fetcher: unavailableFetcher, now: now + 1_200_000
  }), null);
});
