import test from "node:test";
import assert from "node:assert/strict";
import { createPairingManager } from "./pairing-manager.js";

test("pairing requires a valid one-time code and explicit desktop approval", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  assert.throws(() => pairing.requestPairing({
    sessionId: session.sessionId,
    code: "wrong-code",
    deviceName: "iPhone"
  }), /invalid/);
  const next = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: next.sessionId,
    code: next.code,
    deviceName: "iPhone"
  });
  assert.equal(pairing.listDevices().length, 0);
  assert.throws(() => pairing.approveRequest({
    requestId: request.requestId,
    scopes: ["chat.use"]
  }), /explicit approval/);
  const denied = pairing.approveRequest({ requestId: request.requestId, approved: false });
  assert.deepEqual(denied, { approved: false });
  assert.equal(pairing.listDevices().length, 0);
});

test("approved devices receive one-time scoped tokens and can be revoked", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "Freedom iPhone"
  });
  const result = pairing.approveRequest({
    requestId: request.requestId,
    approved: true,
    scopes: ["chat.use", "models.list"]
  });
  assert.equal(result.approved, true);
  assert.equal(typeof result.token, "string");
  assert.equal(pairing.authenticate(result.token, "chat.use").id, result.device.id);
  assert.equal(pairing.authenticate(result.token, "models.list").id, result.device.id);
  assert.equal(pairing.authenticate(result.token, "memory.notes.read"), null);
  assert.equal(pairing.authenticate("x".repeat(48)), null);
  assert.equal(pairing.revoke(result.device.id), true);
  assert.equal(pairing.authenticate(result.token), null);
  assert.equal(pairing.revoke(result.device.id), false);
  assert.equal(pairing.listDevices()[0].revokedAt !== null, true);
});

test("pairing sessions are one-time and expire", () => {
  let time = 1_000;
  const pairing = createPairingManager({ now: () => time, sessionTtlMs: 30_000, requestTtlMs: 15_000 });
  const expired = pairing.createSession();
  time += 30_000;
  assert.throws(() => pairing.requestPairing({
    sessionId: expired.sessionId,
    code: expired.code,
    deviceName: "iPhone"
  }), /expired/);

  const session = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "iPhone"
  });
  assert.throws(() => pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "iPhone"
  }), /unavailable/);
  time += 15_000;
  assert.throws(() => pairing.approveRequest({
    requestId: request.requestId,
    approved: true,
    scopes: ["chat.use"]
  }), /expired/);
});

test("pairing rejects unsupported scopes and locks a session after repeated guesses", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "iPhone"
  });
  assert.throws(() => pairing.approveRequest({
    requestId: request.requestId,
    approved: true,
    scopes: ["filesystem.root"]
  }), /unsupported/);
  const guesses = pairing.createSession();
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.throws(() => pairing.requestPairing({
      sessionId: guesses.sessionId,
      code: "incorrect",
      deviceName: "Unknown"
    }), /invalid|attempt limit/);
  }
  assert.throws(() => pairing.requestPairing({
    sessionId: guesses.sessionId,
    code: guesses.code,
    deviceName: "iPhone"
  }), /unavailable/);
});

test("pairing bounds and validates manager configuration and request inputs", () => {
  assert.throws(() => createPairingManager({ sessionTtlMs: 1000 }), /lifetime/);
  const pairing = createPairingManager();
  const session = pairing.createSession();
  assert.throws(() => pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: ""
  }), /Device name/);
});


test("pending pairing metadata is safe to display and omits the one-time code", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "Freedom iPhone"
  });
  const pending = pairing.listPendingRequests();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, request.requestId);
  assert.equal(pending[0].name, "Freedom iPhone");
  assert.equal(Object.hasOwn(pending[0], "code"), false);
  pairing.approveRequest({ requestId: request.requestId, approved: false });
  assert.deepEqual(pairing.listPendingRequests(), []);
});
