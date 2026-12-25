import test from "node:test";
import assert from "node:assert/strict";
import { actionApprovalDigest } from "./action-policy.js";
import { executeApprovedReadOnlyAction } from "./read-only-action-adapters.js";

function makeAction(tool = "web.search", parameters = { query: "Project Freedom" }, target = "Project Freedom") {
  return {
    id: "action-1", userId: "user-a", tool, target, parameters,
    scopes: [tool], risk: "read_only",
    expiresAt: "2030-01-01T00:00:00.000Z"
  };
}
async function approvalFor(action, overrides = {}) {
  return {
    userId: action.userId, actionId: action.id,
    actionDigest: await actionApprovalDigest(action),
    expiresAt: "2030-01-01T00:00:00.000Z",
    explicitConfirmation: false, usedAt: null,
    ...overrides
  };
}
const now = Date.parse("2029-01-01T00:00:00.000Z");

test("executes exact digest-approved web search through injected adapter", async () => {
  const action = makeAction();
  const approval = await approvalFor(action);
  let received;
  const output = await executeApprovedReadOnlyAction({
    action, approval, grantedScopes: action.scopes, now,
    adapters: { search: async input => { received = input; return { results: ["source"] }; } }
  });
  assert.deepEqual(received, { query: "Project Freedom" });
  assert.deepEqual(JSON.parse(output), { results: ["source"] });
});

test("executes exact digest-approved public HTTPS open through injected adapter", async () => {
  const url = "https://example.com/docs";
  const action = makeAction("web.open", { url }, url);
  const output = await executeApprovedReadOnlyAction({
    action, approval: await approvalFor(action), grantedScopes: action.scopes, now,
    adapters: { open: async input => ({ url: input.url, content: "read-only" }) }
  });
  assert.equal(JSON.parse(output).content, "read-only");
});

test("rejects changed parameters, wrong owner, replay, and missing scopes", async () => {
  const action = makeAction();
  const approval = await approvalFor(action);
  await assert.rejects(executeApprovedReadOnlyAction({
    action: { ...action, target: "different query" }, approval,
    grantedScopes: action.scopes, now, adapters: { search: async () => ({}) }
  }), /parameters changed|target/);
  await assert.rejects(executeApprovedReadOnlyAction({
    action, approval: { ...approval, userId: "user-b" },
    grantedScopes: action.scopes, now, adapters: { search: async () => ({}) }
  }), /owner/);
  await assert.rejects(executeApprovedReadOnlyAction({
    action, approval: { ...approval, usedAt: "2028-01-01T00:00:00.000Z" },
    grantedScopes: action.scopes, now, adapters: { search: async () => ({}) }
  }), /already been used/);
  await assert.rejects(executeApprovedReadOnlyAction({
    action, approval, grantedScopes: [], now,
    adapters: { search: async () => ({}) }
  }), /scope/);
});

test("refuses consequential tools and private or non-HTTPS destinations", async () => {
  const action = { ...makeAction("email.send", {}, "recipient@example.com"), risk: "consequential" };
  await assert.rejects(executeApprovedReadOnlyAction({
    action, approval: await approvalFor(action, { explicitConfirmation: true }), grantedScopes: action.scopes, now,
    adapters: { search: async () => ({}) }
  }), /Only approved read-only/);

  for (const url of ["http://example.com", "https://127.0.0.1/admin", "https://localhost/"]) {
    const openAction = makeAction("web.open", { url }, url);
    await assert.rejects(executeApprovedReadOnlyAction({
      action: openAction, approval: await approvalFor(openAction),
      grantedScopes: openAction.scopes, now, adapters: { open: async () => ({}) }
    }), /public HTTPS/);
  }
});

test("recognized email and file read proposals remain blocked until provider adapters exist", async () => {
  let adapterCalls = 0;
  for (const tool of ["email.search", "email.read", "file.list", "file.read"]) {
    const action = makeAction(tool, { query: "recent items" }, "recent items");
    await assert.rejects(executeApprovedReadOnlyAction({
      action, approval: await approvalFor(action), grantedScopes: action.scopes, now,
      adapters: {
        search: async () => { adapterCalls += 1; return {}; },
        open: async () => { adapterCalls += 1; return {}; }
      }
    }), /Only approved read-only web actions are supported/);
  }
  assert.equal(adapterCalls, 0, "unsupported providers must never reach a web adapter");
});

test("fails closed when adapter is absent or output is oversized", async () => {
  const action = makeAction();
  const approval = await approvalFor(action);
  await assert.rejects(executeApprovedReadOnlyAction({
    action, approval, grantedScopes: action.scopes, now, adapters: {}
  }), /not configured/);
  await assert.rejects(executeApprovedReadOnlyAction({
    action, approval, grantedScopes: action.scopes, now,
    adapters: { search: async () => "x".repeat(12_001) }
  }), /output limit/);
});
