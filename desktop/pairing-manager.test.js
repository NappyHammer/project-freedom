import test from "node:test";
import assert from "node:assert/strict";
import { createPairingManager } from "./pairing-manager.js";

test("pairing requires a valid one-time code and explicit desktop approval", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  assert.throws(() => pairing.requestPairing({
    sessionId: session.sessionId,
    code: "wrong-code",
    deviceName: "iPhone",
    deliverySecret: "d".repeat(43)
  }), /invalid/);
  const next = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: next.sessionId,
    code: next.code,
    deviceName: "iPhone",
    deliverySecret: "d".repeat(43)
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
    deviceName: "Freedom iPhone",
    deliverySecret: "d".repeat(43)
  });
  const result = pairing.approveRequest({
    requestId: request.requestId,
    approved: true,
    scopes: ["chat.use", "models.list", "capabilities.run", "agent.tasks.run", "development.inspect", "development.patch", "development.verify", "development.cycle"]
  });
  assert.equal(result.approved, true);
  assert.equal(typeof result.token, "string");
  assert.equal(pairing.authenticate(result.token, "chat.use").id, result.device.id);
  assert.equal(pairing.authenticate(result.token, "models.list").id, result.device.id);
  assert.equal(pairing.authenticate(result.token, "agent.tasks.run").id, result.device.id);
  assert.equal(pairing.authenticate(result.token, "development.cycle").id, result.device.id);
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
    deviceName: "iPhone",
    deliverySecret: "d".repeat(43)
  }), /expired/);

  const session = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "iPhone",
    deliverySecret: "d".repeat(43)
  });
  assert.throws(() => pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "iPhone",
    deliverySecret: "d".repeat(43)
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
    deviceName: "iPhone",
    deliverySecret: "d".repeat(43)
  });
  assert.throws(() => pairing.approveRequest({
    requestId: request.requestId,
    approved: true,
    scopes: []
  }), /unsupported/);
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
      deviceName: "Unknown",
      deliverySecret: "d".repeat(43)
    }), /invalid|attempt limit/);
  }
  assert.throws(() => pairing.requestPairing({
    sessionId: guesses.sessionId,
    code: guesses.code,
    deviceName: "iPhone",
    deliverySecret: "d".repeat(43)
  }), /unavailable/);
});

test("pairing bounds and validates manager configuration and request inputs", () => {
  assert.throws(() => createPairingManager({ sessionTtlMs: 1000 }), /lifetime/);
  const pairing = createPairingManager();
  const session = pairing.createSession();
  assert.throws(() => pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "",
    deliverySecret: "d".repeat(43)
  }), /Device name/);
});


test("pending pairing metadata is safe to display and omits the one-time code", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  const request = pairing.requestPairing({
    sessionId: session.sessionId,
    code: session.code,
    deviceName: "Freedom iPhone",
    deliverySecret: "d".repeat(43)
  });
  const pending = pairing.listPendingRequests();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, request.requestId);
  assert.equal(pending[0].name, "Freedom iPhone");
  assert.equal(Object.hasOwn(pending[0], "code"), false);
  pairing.approveRequest({ requestId: request.requestId, approved: false });
  assert.deepEqual(pairing.listPendingRequests(), []);
});

test("approved pairing credential is claimed once using the device-held secret", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  const secret = "s".repeat(43);
  const request = pairing.requestPairing({ sessionId: session.sessionId, code: session.code, deviceName: "iPhone", deliverySecret: secret });
  assert.deepEqual(pairing.claimApprovedPairing({ requestId: request.requestId, deliverySecret: secret }), { status: "pending" });
  pairing.approveRequest({ requestId: request.requestId, approved: true, scopes: ["chat.use"] });
  const claimed = pairing.claimApprovedPairing({ requestId: request.requestId, deliverySecret: secret });
  assert.equal(claimed.status, "approved");
  assert.equal(pairing.authenticate(claimed.token, "chat.use").id, claimed.device.id);
  assert.throws(() => pairing.claimApprovedPairing({ requestId: request.requestId, deliverySecret: secret }), /unavailable/);
});

test("pairing credential cannot be claimed with an incorrect delivery secret", () => {
  const pairing = createPairingManager();
  const session = pairing.createSession();
  const request = pairing.requestPairing({ sessionId: session.sessionId, code: session.code, deviceName: "iPhone", deliverySecret: "a".repeat(43) });
  pairing.approveRequest({ requestId: request.requestId, approved: true, scopes: ["chat.use"] });
  assert.throws(() => pairing.claimApprovedPairing({ requestId: request.requestId, deliverySecret: "b".repeat(43) }), /proof is invalid/);
});
