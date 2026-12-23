import test from "node:test";
import assert from "node:assert/strict";
import { verifyFreedomRunnerToken } from "./github-actions-auth.js";

function encode(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function tokenFor(privateKey, claims, kid = "runner-key") {
  const header = encode({ alg: "RS256", typ: "JWT", kid });
  const payload = encode(claims);
  const input = header + "." + payload;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(input));
  let binary = "";
  for (const byte of new Uint8Array(signature)) binary += String.fromCharCode(byte);
  return input + "." + btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function fixture() {
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: crypto.randomUUID(), use: "sig", alg: "RS256" });
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "project-freedom-patch-queue",
    repository: "NappyHammer/project-freedom",
    repository_id: "1507473486",
    repository_owner_id: "372244906",
    ref: "refs/heads/main",
    workflow_ref: "NappyHammer/project-freedom/.github/workflows/code-patch-queue.yml@refs/heads/main",
    event_name: "schedule",
    run_id: "12345",
    jti: crypto.randomUUID(),
    iat: now,
    nbf: now - 5,
    exp: now + 300
  };
  return { keys, jwk, claims, now };
}

test("GitHub Actions OIDC verifier accepts only the pinned Project Freedom runner workflow", async () => {
  const originalFetch = globalThis.fetch;
  const f = await fixture();
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [f.jwk] }), { status: 200 });
  try {
    const token = await tokenFor(f.keys.privateKey, f.claims, f.jwk.kid);
    const verified = await verifyFreedomRunnerToken(token, { now: f.now * 1000 });
    assert.equal(verified.repository, "NappyHammer/project-freedom");
    assert.equal(verified.runId, "12345");
    assert.equal(verified.eventName, "schedule");
    const pushToken = await tokenFor(f.keys.privateKey, { ...f.claims, event_name: "push" }, f.jwk.kid);
    const pushVerified = await verifyFreedomRunnerToken(pushToken, { now: f.now * 1000 });
    assert.equal(pushVerified.eventName, "push");
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub Actions OIDC verifier rejects wrong repository, ref, workflow, event, audience and expired tokens", async () => {
  const originalFetch = globalThis.fetch;
  const f = await fixture();
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [f.jwk] }), { status: 200 });
  try {
    for (const change of [
      { repository: "attacker/other-repo" },
      { repository_id: "1" },
      { repository_owner_id: "2" },
      { run_id: "not-a-number" },
      { ref: "refs/heads/feature/untrusted" },
      { workflow_ref: "NappyHammer/project-freedom/.github/workflows/other.yml@refs/heads/main" },
      { event_name: "pull_request" },
      { aud: "another-audience" },
      { exp: f.now - 1 }
    ]) {
      const token = await tokenFor(f.keys.privateKey, { ...f.claims, ...change });
      assert.equal(await verifyFreedomRunnerToken(token, { now: f.now * 1000 }), null);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("GitHub Actions OIDC verifier rejects malformed and forged signatures", async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [f.jwk] }), { status: 200 });
  try {
    assert.equal(await verifyFreedomRunnerToken("not-a-jwt", { now: f.now * 1000 }), null);
    const other = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true, ["sign", "verify"]
    );
    const forged = await tokenFor(other.privateKey, f.claims, f.jwk.kid);
    assert.equal(await verifyFreedomRunnerToken(forged, { now: f.now * 1000 }), null);
  } finally { globalThis.fetch = originalFetch; }
});


test("GitHub Actions OIDC verifier accepts trusted push, schedule, and manual dispatch events", async () => {
  const originalFetch = globalThis.fetch;
  const f = await fixture();
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [f.jwk] }), { status: 200 });
  try {
    for (const eventName of ["push", "schedule", "workflow_dispatch"]) {
      const token = await tokenFor(f.keys.privateKey, { ...f.claims, event_name: eventName, jti: crypto.randomUUID() }, f.jwk.kid);
      const verified = await verifyFreedomRunnerToken(token, { now: f.now * 1000 });
      assert.equal(verified.eventName, eventName);
    }
  } finally { globalThis.fetch = originalFetch; }
});
