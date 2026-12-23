import test from "node:test";
import assert from "node:assert/strict";
import { decryptSecret } from "./secret-vault.js";
import { connectMemohAccount, listMemohBots, normalizeMemohBaseUrl } from "./memoh-bridge.js";

const key = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => 31 - index)));
const allowedOrigins = ["https://memoh.example"];

test("Memoh server URL is HTTPS, origin-allowlisted, and preserves an API base path", () => {
  assert.equal(
    normalizeMemohBaseUrl("https://memoh.example/api/", allowedOrigins),
    "https://memoh.example/api"
  );
  assert.throws(() => normalizeMemohBaseUrl("http://memoh.example", allowedOrigins), /HTTPS/);
  assert.throws(() => normalizeMemohBaseUrl("https://attacker.example", allowedOrigins), /not allowlisted/);
  assert.throws(() => normalizeMemohBaseUrl("https://user:pass@memoh.example/api", allowedOrigins), /HTTPS URL/);
  assert.throws(() => normalizeMemohBaseUrl("https://memoh.example:8443/api", allowedOrigins), /HTTPS URL/);
  assert.throws(() => normalizeMemohBaseUrl("https://memoh.example/api?next=https://attacker.example", allowedOrigins), /HTTPS URL/);
});

test("Memoh sign-in sends credentials only to the allowlisted server and returns an encrypted token envelope", async () => {
  let requestUrl = "";
  let requestOptions;
  const credential = await connectMemohAccount({
    baseUrl: "https://memoh.example/api",
    username: "test-user",
    password: "never-store-this-password",
    userId: "access-user-123",
    allowedOrigins,
    encryptionKey: key,
    now: 1_800_000_000_000,
    fetcher: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify({ access_token: "memoh-secret-access-token" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });
  assert.equal(requestUrl, "https://memoh.example/api/auth/login");
  assert.equal(requestOptions.redirect, "error");
  assert.equal(requestOptions.cache, "no-store");
  assert.equal(JSON.parse(requestOptions.body).password, "never-store-this-password");
  assert.equal(credential.baseUrl, "https://memoh.example/api");
  assert.equal(JSON.stringify(credential).includes("memoh-secret-access-token"), false);
  assert.equal(JSON.stringify(credential).includes("never-store-this-password"), false);
  assert.equal(
    await decryptSecret(credential.envelope, key, "memoh:access-user-123"),
    "memoh-secret-access-token"
  );
});

test("Memoh sign-in rejects non-allowlisted servers before making a request", async () => {
  let called = false;
  await assert.rejects(connectMemohAccount({
    baseUrl: "https://attacker.example",
    username: "user",
    password: "password",
    userId: "access-user-123",
    allowedOrigins,
    encryptionKey: key,
    fetcher: async () => { called = true; throw new Error("must not fetch"); }
  }), /not allowlisted/);
  assert.equal(called, false);
});

test("Memoh sign-in never persists passwords and rejects bad upstream responses", async () => {
  await assert.rejects(connectMemohAccount({
    baseUrl: "https://memoh.example",
    username: "user",
    password: "password",
    userId: "access-user-123",
    allowedOrigins,
    encryptionKey: key,
    fetcher: async () => new Response(JSON.stringify({ error: "invalid login" }), { status: 401 })
  }), /Memoh sign-in failed/);
  await assert.rejects(connectMemohAccount({
    baseUrl: "https://memoh.example",
    username: "user",
    password: "password",
    userId: "access-user-123",
    allowedOrigins,
    encryptionKey: key,
    fetcher: async () => new Response(JSON.stringify({ access_token: "" }), { status: 200 })
  }), /valid access token/);
});

test("Memoh bot discovery decrypts the token server-side and never returns it", async () => {
  const credential = await connectMemohAccount({
    baseUrl: "https://memoh.example/api",
    username: "user",
    password: "password",
    userId: "access-user-123",
    allowedOrigins,
    encryptionKey: key,
    fetcher: async () => new Response(JSON.stringify({ access_token: "memoh-secret-access-token" }), { status: 200 })
  });
  let requestOptions;
  const bots = await listMemohBots({
    credential,
    userId: "access-user-123",
    encryptionKey: key,
    fetcher: async (url, options) => {
      assert.equal(url, "https://memoh.example/api/bots");
      requestOptions = options;
      return new Response(JSON.stringify({ bots: [{ id: "bot-1", name: "Freedom" }] }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
  });
  assert.equal(requestOptions.headers.authorization, "Bearer memoh-secret-access-token");
  assert.equal(requestOptions.redirect, "error");
  assert.deepEqual(bots.bots, [{ id: "bot-1", name: "Freedom" }]);
  assert.equal(JSON.stringify(bots).includes("memoh-secret-access-token"), false);
});

test("Memoh credentials are bound to the Access user and expired sessions are surfaced", async () => {
  const credential = await connectMemohAccount({
    baseUrl: "https://memoh.example",
    username: "user",
    password: "password",
    userId: "alice",
    allowedOrigins,
    encryptionKey: key,
    fetcher: async () => new Response(JSON.stringify({ access_token: "alice-token" }), { status: 200 })
  });
  await assert.rejects(listMemohBots({
    credential,
    userId: "bob",
    encryptionKey: key,
    fetcher: async () => { throw new Error("must not fetch"); }
  }));
  await assert.rejects(listMemohBots({
    credential,
    userId: "alice",
    encryptionKey: key,
    fetcher: async () => new Response("expired", { status: 401 })
  }), /session has expired/);
});
