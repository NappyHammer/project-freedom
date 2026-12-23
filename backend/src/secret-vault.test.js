import test from "node:test";
import assert from "node:assert/strict";
import { decryptSecret, encryptSecret } from "./secret-vault.js";

const key = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index)));

test("AES-GCM envelope round-trips a provider token without storing plaintext", async () => {
  const token = "memoh-access-token-do-not-store-in-plaintext";
  const envelope = await encryptSecret(token, key, "user:123:memoh");
  assert.equal(envelope.version, 1);
  assert.equal(envelope.algorithm, "A256GCM");
  assert.equal(JSON.stringify(envelope).includes(token), false);
  assert.equal(await decryptSecret(envelope, key, "user:123:memoh"), token);
});

test("AES-GCM uses a fresh nonce for each encryption", async () => {
  const first = await encryptSecret("same-token", key, "user:123:memoh");
  const second = await encryptSecret("same-token", key, "user:123:memoh");
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, second.ciphertext);
});

test("secret envelopes cannot be decrypted with another user's context", async () => {
  const envelope = await encryptSecret("private-token", key, "user:alice:memoh");
  await assert.rejects(
    decryptSecret(envelope, key, "user:bob:memoh"),
    /decrypt|operation|authentication/i
  );
});

test("secret envelopes cannot be decrypted with the wrong key or after tampering", async () => {
  const envelope = await encryptSecret("private-token", key, "user:alice:memoh");
  const wrongKey = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index + 1)));
  await assert.rejects(decryptSecret(envelope, wrongKey, "user:alice:memoh"));
  const tampered = { ...envelope, ciphertext: envelope.ciphertext.slice(0, -1) + (envelope.ciphertext.endsWith("A") ? "B" : "A") };
  await assert.rejects(decryptSecret(tampered, key, "user:alice:memoh"));
});

test("secret encryption rejects invalid key sizes, contexts, and oversized values", async () => {
  const shortKey = btoa("too-short");
  await assert.rejects(encryptSecret("token", shortKey, "user:123:memoh"), /32 bytes/);
  await assert.rejects(encryptSecret("token", key, ""), /context/);
  await assert.rejects(encryptSecret("", key, "user:123:memoh"), /Secret value/);
});
