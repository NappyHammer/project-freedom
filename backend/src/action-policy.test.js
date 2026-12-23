import test from "node:test";
import assert from "node:assert/strict";
import { actionApprovalDigest, checkActionExecution, validateActionProposal } from "./action-policy.js";

function action(overrides = {}) {
  return {
    id: "action-123",
    userId: "user-abc",
    tool: "email.send",
    target: "message:recipient@example.test",
    parameters: {
      to: ["recipient@example.test"],
      subject: "Draft summary",
      body: "Please review this draft."
    },
    scopes: ["email.send:recipient@example.test"],
    risk: "consequential",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides
  };
}

async function approvalFor(value, overrides = {}) {
  return {
    actionId: value.id,
    userId: value.userId,
    actionDigest: await actionApprovalDigest(value),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    explicitConfirmation: true,
    usedAt: null,
    ...overrides
  };
}

test("validates only typed allowlisted action proposals", () => {
  assert.equal(validateActionProposal(action()).ok, true);
  assert.equal(validateActionProposal(action({ tool: "shell.exec" })).ok, false);
  assert.equal(validateActionProposal(action({ tool: "file.delete", risk: "read_only" })).ok, false);
  assert.equal(validateActionProposal(action({ tool: "web.search", risk: "consequential" })).ok, false);
  assert.equal(validateActionProposal(action({ parameters: [] })).ok, false);
  assert.equal(validateActionProposal(action({ scopes: "email.send" })).ok, false);
  assert.equal(validateActionProposal(null).ok, false);
});

test("rejects non-JSON parameters and unknown proposal fields", () => {
  assert.equal(validateActionProposal(action({ parameters: { amount: Number.NaN } })).ok, false);
  assert.equal(validateActionProposal(action({ parameters: { value: undefined } })).ok, false);
  assert.equal(validateActionProposal(action({ unexpected: "not part of the signed contract" })).ok, false);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(validateActionProposal(action({ parameters: cyclic })).ok, false);
  const sparse = new Array(2);
  assert.equal(validateActionProposal(action({ parameters: { values: sparse } })).ok, false);
});

test("rejects prototype-sensitive keys, control characters, duplicate scopes, and cross-tool scopes", () => {
  const dangerous = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.equal(validateActionProposal(action({ parameters: dangerous })).ok, false);
  assert.equal(validateActionProposal(action({ target: "message:\nrecipient@example.test" })).ok, false);
  assert.equal(validateActionProposal(action({ scopes: ["email.send:recipient@example.test", "email.send:recipient@example.test"] })).ok, false);
  assert.equal(validateActionProposal(action({ scopes: ["web.search"] })).ok, false);
  assert.equal(validateActionProposal(action({ scopes: [] })).ok, false);
});

test("canonical action digest is independent of object key insertion order", async () => {
  const original = action();
  const reordered = {
    ...original,
    parameters: {
      body: original.parameters.body,
      to: original.parameters.to,
      subject: original.parameters.subject
    }
  };
  assert.equal(await actionApprovalDigest(original), await actionApprovalDigest(reordered));
});

test("exact owner, action, expiry, scopes, and digest are required", async () => {
  const value = action();
  const approval = await approvalFor(value);
  const allowed = await checkActionExecution({
    action: value,
    approval,
    grantedScopes: ["email.send:recipient@example.test"]
  });
  assert.equal(allowed.allowed, true);

  const wrongOwner = await checkActionExecution({
    action: value,
    approval: { ...approval, userId: "other-user" },
    grantedScopes: value.scopes
  });
  assert.equal(wrongOwner.allowed, false);
  assert.match(wrongOwner.reason, /owner/);

  const wrongAction = await checkActionExecution({
    action: value,
    approval: { ...approval, actionId: "different-action" },
    grantedScopes: value.scopes
  });
  assert.equal(wrongAction.allowed, false);

  const missingScope = await checkActionExecution({
    action: value,
    approval,
    grantedScopes: []
  });
  assert.equal(missingScope.allowed, false);
  assert.match(missingScope.reason, /scope/);

  const used = await checkActionExecution({
    action: value,
    approval: { ...approval, usedAt: new Date().toISOString() },
    grantedScopes: value.scopes
  });
  assert.equal(used.allowed, false);
  assert.match(used.reason, /already been used/);

  const expired = await checkActionExecution({
    action: value,
    approval: { ...approval, expiresAt: new Date(Date.now() - 1).toISOString() },
    grantedScopes: value.scopes
  });
  assert.equal(expired.allowed, false);
  assert.match(expired.reason, /expired/);
});

test("any change to target or parameters invalidates the original approval", async () => {
  const original = action();
  const approval = await approvalFor(original);
  const changed = action({
    parameters: { ...original.parameters, to: ["attacker@example.test"] }
  });
  const result = await checkActionExecution({
    action: changed,
    approval,
    grantedScopes: original.scopes
  });
  assert.equal(result.allowed, false);
  assert.match(result.reason, /changed after approval/);
});

test("consequential actions require explicit confirmation", async () => {
  const value = action();
  const approval = await approvalFor(value, { explicitConfirmation: false });
  const result = await checkActionExecution({
    action: value,
    approval,
    grantedScopes: value.scopes
  });
  assert.equal(result.allowed, false);
  assert.match(result.reason, /Explicit confirmation/);
});

test("read-only actions can pass without consequential confirmation but still require scope", async () => {
  const value = action({
    tool: "web.search",
    target: "https://example.test",
    parameters: { query: "public information" },
    scopes: ["web.search"],
    risk: "read_only"
  });
  const approval = await approvalFor(value, { explicitConfirmation: false });
  const allowed = await checkActionExecution({
    action: value,
    approval,
    grantedScopes: ["web.search"]
  });
  assert.equal(allowed.allowed, true);
  const denied = await checkActionExecution({
    action: value,
    approval,
    grantedScopes: []
  });
  assert.equal(denied.allowed, false);
});

test("requires canonical UTC timestamps for action and approval expiry", async () => {
  for (const expiresAt of ["2026-12-23", "2026-12-23T20:00:00", "December 23, 2026", "2026-02-30T00:00:00.000Z"]) {
    assert.equal(validateActionProposal(action({ expiresAt })).ok, false, expiresAt);
  }
  const value = action();
  const approval = await approvalFor(value);
  for (const expiresAt of ["2026-12-23T20:00:00", "2026-12-23", "2026-02-30T00:00:00.000Z"]) {
    const result = await checkActionExecution({
      action: value,
      approval: { ...approval, expiresAt },
      grantedScopes: value.scopes
    });
    assert.equal(result.allowed, false, expiresAt);
    assert.match(result.reason, /expiry is invalid/);
  }
});

test("fails closed when the execution clock is not a finite timestamp", async () => {
  const value = action();
  const approval = await approvalFor(value);
  for (const now of [Number.NaN, Number.POSITIVE_INFINITY, "not-a-clock", null]) {
    const result = await checkActionExecution({ action: value, approval, now, grantedScopes: value.scopes });
    assert.equal(result.allowed, false);
    assert.match(result.reason, /clock is invalid/);
  }
});
