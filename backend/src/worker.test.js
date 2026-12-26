import test from "node:test";
import assert from "node:assert/strict";
import worker, { FreedomState } from "./worker.js";
import { decryptSecret } from "./secret-vault.js";

class MemoryStorage {
  constructor() { this.values = new Map(); this.lock = Promise.resolve(); }
  async get(key) { return this.values.get(key); }
  async put(key, value) { this.values.set(key, structuredClone(value)); }
  async delete(key) { return this.values.delete(key); }
  async deleteAll() { this.values.clear(); }
  async setAlarm(timestamp) { this.alarmTime = timestamp; }
  async getAlarm() { return this.alarmTime || null; }
  async deleteAlarm() { this.alarmTime = null; }
  transaction(callback) {
    const run = this.lock.then(() => callback(this));
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }
}

class MemoryNamespace {
  constructor(env = {}) {
    this.env = env;
    this.instances = new Map();
    this.instance = this.createInstance();
    this.instances.set("primary", this.instance);
  }
  createInstance() {
    return new FreedomState({ storage: new MemoryStorage() }, this.env);
  }
  idFromName(name) { return name; }
  get(name) {
    if (!this.instances.has(name)) this.instances.set(name, this.createInstance());
    const instance = this.instances.get(name);
    return { fetch: request => instance.fetch(request) };
  }
}

function environment(token = "test-secret") {
  return {
    FREEDOM_API_TOKEN: token,
    FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE: "true",
    FREEDOM_APP_ORIGIN: "https://freedom.example",
    FREEDOM_STATE: new MemoryNamespace()
  };
}

async function call(env, path, { method = "GET", body, token = env.FREEDOM_API_TOKEN, extraHeaders = {}, origin } = {}) {
  const headers = { ...extraHeaders };
  if (origin) headers.origin = origin;
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await worker.fetch(new Request(`https://freedom.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
  return { response, data: await response.json() };
}

async function createAccessToken(privateKey, claims, kid = "test-key") {
  const encode = value => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  };
  const header = encode({ alg: "RS256", typ: "JWT", kid });
  const payload = encode(claims);
  const signingInput = header + "." + payload;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingInput)
  );
  let binary = "";
  for (const byte of new Uint8Array(signature)) binary += String.fromCharCode(byte);
  const encodedSignature = btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return signingInput + "." + encodedSignature;
}

async function accessRequest(env, path, token, { method = "GET", body } = {}) {
  const headers = { "cf-access-jwt-assertion": token, origin: env.FREEDOM_APP_ORIGIN };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await worker.fetch(new Request(`https://freedom.test${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
  return { response, data: await response.json() };
}

test("Cloudflare Access identities partition tasks and idempotency state per user", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  jwk.kid = "test-key";
  jwk.use = "sig";
  jwk.alg = "RS256";
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), {
    status: 200, headers: { "content-type": "application/json" }
  });
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "freedom-team.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "freedom-app-audience";
    const health = await accessRequest(env, "/health", "");
    assert.equal(health.data.deploymentMode, "cloudflare-access-per-user");
    assert.equal(health.data.taskApiUserIsolationConfigured, true);
    assert.equal(health.data.multiUserReady, false);
    const now = Math.floor(Date.now() / 1000);
    const claims = userId => ({
      iss: "https://freedom-team.cloudflareaccess.com",
      aud: ["freedom-app-audience"],
      sub: userId,
      exp: now + 300
    });
    const alice = await createAccessToken(keys.privateKey, claims("access-user-alice"));
    const bob = await createAccessToken(keys.privateKey, claims("access-user-bob"));

    const aliceCreated = await accessRequest(env, "/tasks", alice, {
      method: "POST",
      body: { title: "Alice private task" }
    });
    const bobCreated = await accessRequest(env, "/tasks", bob, {
      method: "POST",
      body: { title: "Bob private task" }
    });
    assert.equal(aliceCreated.response.status, 201);
    assert.equal(bobCreated.response.status, 201);

    const sharedKeyAlice = await worker.fetch(new Request("https://freedom.test/tasks", {
      method: "POST",
      headers: { "cf-access-jwt-assertion": alice, origin: env.FREEDOM_APP_ORIGIN, "content-type": "application/json", "idempotency-key": "same-key" },
      body: JSON.stringify({ title: "Alice idempotent task" })
    }), env);
    const sharedKeyBob = await worker.fetch(new Request("https://freedom.test/tasks", {
      method: "POST",
      headers: { "cf-access-jwt-assertion": bob, origin: env.FREEDOM_APP_ORIGIN, "content-type": "application/json", "idempotency-key": "same-key" },
      body: JSON.stringify({ title: "Bob idempotent task" })
    }), env);
    assert.equal(sharedKeyAlice.status, 201);
    assert.equal(sharedKeyBob.status, 201);

    const crossOriginMutation = await worker.fetch(new Request("https://freedom.test/tasks", {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": alice,
        origin: "https://attacker.example",
        "content-type": "application/json"
      },
      body: JSON.stringify({ title: "Cross-site request" })
    }), env);
    assert.equal(crossOriginMutation.status, 403);

    const badAudience = await createAccessToken(keys.privateKey, {
      ...claims("access-user-alice"), aud: ["wrong-audience"]
    });
    assert.equal((await accessRequest(env, "/tasks", badAudience)).response.status, 401);
    const expiredToken = await createAccessToken(keys.privateKey, {
      ...claims("access-user-alice"), exp: now - 10
    });
    assert.equal((await accessRequest(env, "/tasks", expiredToken)).response.status, 401);
    const [tokenHeader, tokenPayload, tokenSignature] = alice.split(".");
    const tamperedToken = tokenHeader + "." + tokenPayload +
      "." + (tokenSignature[0] === "A" ? "B" : "A") + tokenSignature.slice(1);
    assert.equal((await accessRequest(env, "/tasks", tamperedToken)).response.status, 401);

    const aliceAudit = await accessRequest(env, "/audit", alice);
    const bobAudit = await accessRequest(env, "/audit", bob);
    assert.equal(aliceAudit.data.events.length, 2);
    assert.equal(bobAudit.data.events.length, 2);
    assert.ok(aliceAudit.data.events.every(event => event.entityId !== bobCreated.data.task.id));
    assert.ok(bobAudit.data.events.every(event => event.entityId !== aliceCreated.data.task.id));

    const aliceTasks = await accessRequest(env, "/tasks", alice);
    const bobTasks = await accessRequest(env, "/tasks", bob);
    assert.deepEqual(aliceTasks.data.tasks.map(task => task.title), ["Alice idempotent task", "Alice private task"]);
    assert.deepEqual(bobTasks.data.tasks.map(task => task.title), ["Bob idempotent task", "Bob private task"]);

    const crossUserApprove = await accessRequest(
      env,
      `/tasks/${aliceCreated.data.task.id}/approve`,
      bob,
      { method: "POST" }
    );
    assert.equal(crossUserApprove.response.status, 404);

    const aliceDelete = await accessRequest(env, "/account/data", alice, { method: "DELETE" });
    assert.equal(aliceDelete.response.status, 200);
    assert.equal(aliceDelete.data.deleted, true);
    assert.deepEqual((await accessRequest(env, "/tasks", alice)).data.tasks, []);
    assert.deepEqual((await accessRequest(env, "/audit", alice)).data.events, []);
    assert.deepEqual((await accessRequest(env, "/tasks", bob)).data.tasks.map(task => task.title), [
      "Bob idempotent task", "Bob private task"
    ]);
    assert.equal((await accessRequest(env, "/audit", bob)).data.events.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Durable Object alarm executes an exactly approved read-only web.open action", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => new Response("A public read-only test page.", {
    status: 200, headers: { "content-type": "text/plain" }
  });
  try {
    const storage = new MemoryStorage();
    const state = new FreedomState({ storage }, {});
    const action = {
      id: "read-only-action-1", userId: "user-read-only",
      tool: "web.open", target: "https://example.com/guide",
      parameters: { url: "https://example.com/guide" },
      scopes: ["web.open"], risk: "read_only",
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    };
    const created = await state.fetch(new Request("https://state/actions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(action)
    }));
    assert.equal(created.status, 201);
    const approved = await state.fetch(new Request("https://state/actions/" + action.id + "/approve", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ explicitConfirmation: false })
    }));
    assert.equal(approved.status, 200);
    assert.ok(await storage.getAlarm());

    await state.alarm();
    const records = await storage.get("actions");
    assert.equal(records[0].status, "completed");
    assert.match(records[0].output, /A public read-only test page/);
    assert.equal(records[0].leaseToken, undefined);
    const approvalsValue = await storage.get("actionApprovals");
    const approvals = approvalsValue instanceof Map ? approvalsValue : new Map(Object.entries(approvalsValue || {}));
    assert.ok(approvals.get(action.id).usedAt);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Access action approvals are exact, server-enforced, and consumed once in a transaction", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "action-key", use: "sig", alg: "RS256" });
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "freedom-actions.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "freedom-actions-audience";
    const now = Math.floor(Date.now() / 1000);
    const token = await createAccessToken(keys.privateKey, {
      iss: "https://freedom-actions.cloudflareaccess.com",
      aud: ["freedom-actions-audience"],
      sub: "action-user-alice",
      exp: now + 300
    }, "action-key");
    const bobToken = await createAccessToken(keys.privateKey, {
      iss: "https://freedom-actions.cloudflareaccess.com",
      aud: ["freedom-actions-audience"],
      sub: "action-user-bob",
      exp: now + 300
    }, "action-key");
    const spoofedOwner = await accessRequest(env, "/actions", token, {
      method: "POST",
      body: {
        userId: "action-user-bob",
        tool: "email.send",
        target: "message:recipient@example.test",
        parameters: { to: ["recipient@example.test"], subject: "Spoof", body: "No." },
        scopes: ["email.send:recipient@example.test"],
        risk: "consequential",
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    });
    assert.equal(spoofedOwner.response.status, 400);
    assert.match(spoofedOwner.data.error, /unsupported fields/);

    const proposal = await accessRequest(env, "/actions", token, {
      method: "POST",
      body: {
        tool: "email.send",
        target: "message:recipient@example.test",
        parameters: { to: ["recipient@example.test"], subject: "Approved only", body: "Hello." },
        scopes: ["email.send:recipient@example.test"],
        risk: "consequential",
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    });
    assert.equal(proposal.response.status, 201);
    assert.equal(proposal.data.action.status, "awaiting_approval");
    assert.equal(proposal.data.action.userId, undefined);
    const actionId = proposal.data.action.id;
    const bobList = await accessRequest(env, "/actions", bobToken);
    assert.deepEqual(bobList.data.actions, []);
    const bobApprove = await accessRequest(env, "/actions/" + actionId + "/approve", bobToken, {
      method: "POST", body: { explicitConfirmation: true }
    });
    assert.equal(bobApprove.response.status, 404);

    const deniedApproval = await accessRequest(env, "/actions/" + actionId + "/approve", token, {
      method: "POST", body: { explicitConfirmation: false }
    });
    assert.equal(deniedApproval.response.status, 409);
    assert.match(deniedApproval.data.error, /Explicit confirmation/);

    const approved = await accessRequest(env, "/actions/" + actionId + "/approve", token, {
      method: "POST", body: { explicitConfirmation: true }
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.action.status, "approved_waiting_for_executor");

    const ownerNamespace = [...env.FREEDOM_STATE.instances.values()]
      .find(instance => (instance.state.storage.values.get("actions") || []).some(item => item.id === actionId));
    assert.ok(ownerNamespace);
    const claim = await ownerNamespace.fetch(new Request("https://state/actions/" + actionId + "/claim", { method: "POST" }));
    assert.equal(claim.status, 200);
    const claimData = await claim.json();
    assert.equal(claimData.action.status, "executing");
    assert.equal(typeof claimData.leaseToken, "string");

    const replay = await ownerNamespace.fetch(new Request("https://state/actions/" + actionId + "/claim", { method: "POST" }));
    assert.equal(replay.status, 409);
    assert.match((await replay.json()).error, /not approved/);

    const completed = await ownerNamespace.fetch(new Request("https://state/actions/" + actionId + "/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaseToken: claimData.leaseToken, output: "Draft prepared; no message sent." })
    }));
    assert.equal(completed.status, 200);
    assert.equal((await completed.json()).action.status, "completed");
    const actions = await accessRequest(env, "/actions", token);
    assert.equal(actions.data.actions[0].status, "completed");
    assert.equal(actions.data.actions[0].output, "Draft prepared; no message sent.");
    const audit = await accessRequest(env, "/audit", token);
    assert.equal(audit.response.status, 200);
    const actionEvents = audit.data.events.filter(event => event.entityType === "action" && event.entityId === actionId);
    assert.deepEqual(actionEvents.map(event => event.event).sort(), ["approved", "claimed", "completed", "proposed"]);
    assert.ok(actionEvents.every(event => typeof event.timestamp === "string" && event.timestamp.length > 0));
    assert.ok(actionEvents.every(event => !JSON.stringify(event).includes("recipient@example.test")));
    const exported = await accessRequest(env, "/account/export", token);
    assert.equal(exported.response.status, 200);
    assert.equal(exported.data.actions[0].id, actionId);
    assert.equal(exported.data.memoh.connected, false);
    const exportedJson = JSON.stringify(exported.data);
    assert.equal(exportedJson.includes("actionDigest"), false);
    assert.equal(exportedJson.includes("leaseToken"), false);
    assert.equal(exportedJson.includes("userId"), false);
    const secondProposal = await accessRequest(env, "/actions", token, {
      method: "POST",
      body: {
        tool: "email.send",
        target: "message:second-recipient@example.test",
        parameters: { to: ["second-recipient@example.test"], subject: "Cancel me", body: "Not sent." },
        scopes: ["email.send:second-recipient@example.test"],
        risk: "consequential",
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    });
    assert.equal(secondProposal.response.status, 201);
    const secondId = secondProposal.data.action.id;
    const secondApproval = await accessRequest(env, "/actions/" + secondId + "/approve", token, {
      method: "POST", body: { explicitConfirmation: true }
    });
    assert.equal(secondApproval.response.status, 200);
    const cancelled = await accessRequest(env, "/actions/" + secondId + "/cancel", token, { method: "POST" });
    assert.equal(cancelled.response.status, 200);
    assert.equal(cancelled.data.action.status, "cancelled");
    const secondOwnerNamespace = [...env.FREEDOM_STATE.instances.values()]
      .find(instance => (instance.state.storage.values.get("actions") || []).some(item => item.id === secondId));
    assert.ok(secondOwnerNamespace);
    const cancelledClaim = await secondOwnerNamespace.fetch(new Request("https://state/actions/" + secondId + "/claim", { method: "POST" }));
    assert.equal(cancelledClaim.status, 409);

    const deleted = await accessRequest(env, "/account/data", token, { method: "DELETE" });
    assert.equal(deleted.response.status, 200);
    assert.deepEqual((await accessRequest(env, "/actions", token)).data.actions, []);
    assert.deepEqual((await accessRequest(env, "/actions", bobToken)).data.actions, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Memoh login bridge encrypts per-user sessions and never returns bearer tokens", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "test-key", use: "sig", alg: "RS256" });
  const now = Math.floor(Date.now() / 1000);
  const token = await createAccessToken(keys.privateKey, {
    iss: "https://memoh-login.cloudflareaccess.com",
    aud: ["memoh-login-audience"],
    sub: "memoh-user-alice",
    exp: now + 300
  });
  const providerToken = "memoh-secret-token-must-never-reach-the-browser";
  const calls = [];
  let rejectNextProxy = false;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("/cdn-cgi/access/certs")) {
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    }
    if (url === "https://memoh.example/api/auth/login") {
      return new Response(JSON.stringify({ access_token: providerToken, expires_at: new Date(Date.now() + 60 * 60_000).toISOString() }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots") {
      if (rejectNextProxy) {
        rejectNextProxy = false;
        return new Response("{}", { status: 401 });
      }
      return new Response(JSON.stringify({ items: [{ id: "bot-1", name: "Test bot" }] }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/sessions?types=chat&limit=30") {
      return new Response(JSON.stringify({ items: [{ id: "session-1" }] }), { status: 200 });
    }
    throw new Error("Unexpected outbound request: " + url);
  };
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "memoh-login.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "memoh-login-audience";
    env.MEMOH_API_BASE_URL = "https://memoh.example/api";
    env.FREEDOM_ENCRYPTION_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index)));
    const connected = await accessRequest(env, "/memoh/session", token, {
      method: "POST",
      body: { username: "alice", password: "one-time-password" }
    });
    assert.equal(connected.response.status, 200);
    assert.deepEqual(connected.data, { ok: true, connected: true });
    assert.equal(JSON.stringify(connected.data).includes(providerToken), false);
    assert.equal(calls.some(call => call.url === "https://memoh.example/api/auth/login"), true);
    assert.equal(calls.find(call => call.url === "https://memoh.example/api/auth/login").init.redirect, "error");

    const status = await accessRequest(env, "/memoh/session", token);
    assert.equal(status.data.connected, true);
    assert.equal(typeof status.data.connectedAt, "string");
    const bobToken = await createAccessToken(keys.privateKey, {
      iss: "https://memoh-login.cloudflareaccess.com",
      aud: ["memoh-login-audience"],
      sub: "memoh-user-bob",
      exp: now + 300
    }, "test-key");
    const bobBots = await accessRequest(env, "/memoh/bots", bobToken);
    assert.equal(bobBots.response.status, 409);
    assert.match(bobBots.data.error, /Connect a Memoh account first/);

    const bots = await accessRequest(env, "/memoh/bots", token);
    assert.equal(bots.response.status, 200);
    assert.equal(bots.data.items[0].id, "bot-1");
    const sessions = await accessRequest(env, "/memoh/bots/bot-1/sessions?types=chat&limit=30", token);
    assert.equal(sessions.data.items[0].id, "session-1");
    const proxiedCall = calls.find(call => call.url === "https://memoh.example/api/bots");
    assert.equal(proxiedCall.init.headers.authorization, "Bearer " + providerToken);
    assert.equal(JSON.stringify(bots.data).includes(providerToken), false);
    const blockedQuery = await accessRequest(env, "/memoh/bots?arbitrary=1", token);
    assert.equal(blockedQuery.response.status, 400);
    rejectNextProxy = true;
    const expired = await accessRequest(env, "/memoh/bots", token);
    assert.equal(expired.response.status, 401);
    assert.equal((await accessRequest(env, "/memoh/session", token)).data.connected, false);
    const reconnected = await accessRequest(env, "/memoh/session", token, {
      method: "POST",
      body: { username: "alice", password: "one-time-password" }
    });
    assert.equal(reconnected.response.status, 200);
    const stored = [...env.FREEDOM_STATE.instances.values()]
      .map(instance => instance.state.storage.values.get("memohCredential"))
      .find(Boolean);
    assert.ok(stored?.envelope);
    assert.equal(stored.baseUrl, undefined);
    assert.equal(JSON.stringify(stored).includes(providerToken), false);
    assert.equal(JSON.stringify(stored).includes("one-time-password"), false);

    const disconnected = await accessRequest(env, "/memoh/session", token, { method: "DELETE" });
    assert.equal(disconnected.data.disconnected, true);
    assert.equal((await accessRequest(env, "/memoh/session", token)).data.connected, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("per-user task and action proposal creation limits reject bursts", async () => {
  const state = new FreedomState({ storage: new MemoryStorage() }, {});
  for (let index = 0; index < 20; index++) {
    const response = await state.fetch(new Request("https://state/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Task " + index })
    }));
    assert.equal(response.status, 201);
  }
  const taskLimited = await state.fetch(new Request("https://state/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Task overflow" })
  }));
  assert.equal(taskLimited.status, 429);

  for (let index = 0; index < 20; index++) {
    const response = await state.fetch(new Request("https://state/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "action-rate-" + index,
        userId: "user-rate-limit-test",
        tool: "email.send",
        target: "message:rate-limit@example.test",
        parameters: { to: ["rate-limit@example.test"], subject: "Rate test", body: "No send." },
        scopes: ["email.send:rate-limit@example.test"],
        risk: "consequential",
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      })
    }));
    assert.equal(response.status, 201);
  }
  const actionLimited = await state.fetch(new Request("https://state/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "action-rate-overflow",
      userId: "user-rate-limit-test",
      tool: "email.send",
      target: "message:rate-limit@example.test",
      parameters: { to: ["rate-limit@example.test"], subject: "Rate test", body: "No send." },
      scopes: ["email.send:rate-limit@example.test"],
      risk: "consequential",
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    })
  }));
  assert.equal(actionLimited.status, 429, JSON.stringify(await actionLimited.clone().json()));
});

test("Memoh login attempt limiter caps one Access user at five attempts per fifteen minutes", async () => {
  const state = new FreedomState({ storage: new MemoryStorage() }, {});
  for (let index = 0; index < 5; index++) {
    const response = await state.fetch(new Request("https://state/memoh/login-attempt", { method: "POST" }));
    assert.equal(response.status, 200);
  }
  const limited = await state.fetch(new Request("https://state/memoh/login-attempt", { method: "POST" }));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).limited, true);
});

test("Memoh login bridge fails closed without encryption configuration or in prototype mode", async () => {
  const env = environment();
  const prototype = await call(env, "/memoh/session", {
    method: "POST",
    body: { username: "alice", password: "secret" }
  });
  assert.equal(prototype.response.status, 403);

  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "test-key", use: "sig", alg: "RS256" });
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  try {
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "memoh-no-key.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "memoh-no-key-audience";
    env.MEMOH_API_BASE_URL = "https://memoh.example/api";
    const now = Math.floor(Date.now() / 1000);
    const token = await createAccessToken(keys.privateKey, {
      iss: "https://memoh-no-key.cloudflareaccess.com",
      aud: ["memoh-no-key-audience"],
      sub: "memoh-user-no-key",
      exp: now + 300
    });
    const missingKey = await accessRequest(env, "/memoh/session", token, {
      method: "POST",
      body: { username: "alice", password: "secret" }
    });
    assert.equal(missingKey.response.status, 503);
    assert.match(missingKey.data.error, /encryption/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Memoh WebSocket ticket consumption is one-time and expires", async () => {
  const internal = environment().FREEDOM_STATE.instance;
  const nonce = crypto.randomUUID();
  const expiresAt = Date.now() + 20_000;
  const consume = () => internal.fetch(new Request("https://state/memoh/ws-ticket/consume", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nonce, expiresAt })
  }));
  assert.equal((await consume()).status, 200);
  assert.equal((await consume()).status, 401);

  const expired = await internal.fetch(new Request("https://state/memoh/ws-ticket/consume", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nonce: crypto.randomUUID(), expiresAt: Date.now() - 1 })
  }));
  assert.equal(expired.status, 401);
});

test("Memoh WebSocket ticket issuance is rate-limited per Access user", async () => {
  const internal = environment().FREEDOM_STATE.instance;
  for (let index = 0; index < 30; index++) {
    const response = await internal.fetch(new Request("https://state/memoh/ws-ticket/issue", { method: "POST" }));
    assert.equal(response.status, 200);
  }
  const limited = await internal.fetch(new Request("https://state/memoh/ws-ticket/issue", { method: "POST" }));
  assert.equal(limited.status, 429);
});

test("Memoh WebSocket proxy uses a one-time ticket and Authorization header, never a token URL", async () => {
  const originalFetch = globalThis.fetch;
  const OriginalResponse = globalThis.Response;
  const OriginalWebSocketPair = globalThis.WebSocketPair;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "memoh-ws-key", use: "sig", alg: "RS256" });
  const now = Math.floor(Date.now() / 1000);
  const accessToken = await createAccessToken(keys.privateKey, {
    iss: "https://memoh-ws.cloudflareaccess.com",
    aud: ["memoh-ws-audience"],
    sub: "memoh-ws-user",
    exp: now + 300
  }, "memoh-ws-key");
  const providerToken = "memoh-ws-provider-secret";
  const pairState = { pair: null, upstream: null, upstreamCalls: [] };

  class FakeSocket {
    constructor() { this.readyState = 1; this.listeners = new Map(); this.sent = []; this.accepted = false; }
    accept() { this.accepted = true; }
    addEventListener(type, callback) {
      const list = this.listeners.get(type) || [];
      list.push(callback);
      this.listeners.set(type, list);
    }
    send(data) { this.sent.push(data); }
    close(code, reason) { this.readyState = 3; this.closed = { code, reason }; }
    emit(type, event = {}) {
      for (const callback of this.listeners.get(type) || []) callback(event);
    }
  }

  class FakeWebSocketPair {
    constructor() {
      this[0] = new FakeSocket();
      this[1] = new FakeSocket();
      pairState.pair = this;
    }
  }

  class ResponseWithWebSocket extends OriginalResponse {
    constructor(body, init = {}) {
      if (init.status === 101) {
        return { status: 101, webSocket: init.webSocket, headers: new Headers(init.headers) };
      }
      super(body, init);
    }
  }

  globalThis.WebSocketPair = FakeWebSocketPair;
  globalThis.Response = ResponseWithWebSocket;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/cdn-cgi/access/certs")) {
      return new OriginalResponse(JSON.stringify({ keys: [jwk] }), { status: 200 });
    }
    if (url === "https://memoh.example/api/auth/login") {
      return new OriginalResponse(JSON.stringify({ access_token: providerToken, expires_at: new Date(Date.now() + 60 * 60_000).toISOString() }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/web/ws") {
      pairState.upstreamCalls.push({ url, init });
      pairState.upstream = new FakeSocket();
      return { status: 101, webSocket: pairState.upstream };
    }
    throw new Error("Unexpected upstream request: " + url);
  };

  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "memoh-ws.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "memoh-ws-audience";
    env.MEMOH_API_BASE_URL = "https://memoh.example/api";
    env.FREEDOM_ENCRYPTION_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index + 3)));

    const connected = await accessRequest(env, "/memoh/session", accessToken, {
      method: "POST", body: { username: "alice", password: "one-time-password" }
    });
    assert.equal(connected.response.status, 200);

    const issued = await accessRequest(env, "/memoh/ws-ticket", accessToken, {
      method: "POST", body: { botId: "bot-1" }
    });
    assert.equal(issued.response.status, 200);
    assert.equal(typeof issued.data.ticket, "string");
    assert.equal(issued.data.ticket.includes(providerToken), false);

    const protocols = "freedom-chat-v1, freedom-auth." + issued.data.ticket;
    const wsRequest = (origin, botId = "bot-1", query = "") => new Request(
      "https://freedom.test/memoh/bots/" + botId + "/web/ws" + (query ? "?" + query : ""),
      { headers: { origin, upgrade: "websocket", "sec-websocket-protocol": protocols } }
    );
    const wrongOrigin = await worker.fetch(wsRequest("https://attacker.example"), env);
    assert.equal(wrongOrigin.status, 403);
    const wrongBot = await worker.fetch(wsRequest(env.FREEDOM_APP_ORIGIN, "bot-2"), env);
    assert.equal(wrongBot.status, 401);
    const queryToken = await worker.fetch(wsRequest(env.FREEDOM_APP_ORIGIN, "bot-1", "token=must-not-appear"), env);
    assert.equal(queryToken.status, 400);

    const opened = await worker.fetch(wsRequest(env.FREEDOM_APP_ORIGIN), env);
    assert.equal(opened.status, 101);
    assert.equal(opened.headers.get("sec-websocket-protocol"), "freedom-chat-v1");
    assert.equal(opened.webSocket, pairState.pair[0]);
    assert.equal(pairState.upstreamCalls.length, 1);
    assert.equal(pairState.upstreamCalls[0].url.includes("?"), false);
    assert.equal(pairState.upstreamCalls[0].init.headers.authorization, "Bearer " + providerToken);
    assert.equal(pairState.upstreamCalls[0].init.headers.upgrade, "websocket");
    assert.equal(pairState.upstreamCalls[0].init.credentials, "omit");
    assert.equal(pairState.upstreamCalls[0].init.redirect, "error");
    assert.equal(pairState.upstreamCalls[0].init.cache, "no-store");
    assert.equal(pairState.upstreamCalls[0].init.headers["sec-websocket-protocol"], undefined);
    assert.equal(pairState.pair[1].accepted, true);
    assert.equal(pairState.upstream.accepted, true);

    pairState.pair[1].emit("message", { data: "client-frame" });
    pairState.upstream.emit("message", { data: "server-frame" });
    assert.deepEqual(pairState.upstream.sent, ["client-frame"]);
    assert.deepEqual(pairState.pair[1].sent, ["server-frame"]);
    const wsAudit = await accessRequest(env, "/audit", accessToken);
    assert.ok(wsAudit.data.events.some(event => event.entityType === "memoh" && event.event === "chat_connected"));
    pairState.upstream.emit("message", { data: JSON.stringify({
      type: "tool", name: "email.send", approval: { approval_id: "approval-audit-1", status: "pending" }
    }) });
    pairState.pair[1].emit("message", { data: JSON.stringify({
      type: "tool_approval_response", decision_id: "approval-audit-1", decision: "approve"
    }) });
    await new Promise(resolve => setTimeout(resolve, 10));
    const decisionAudit = await accessRequest(env, "/audit", accessToken);
    assert.ok(decisionAudit.data.events.some(event => event.event === "tool_approval_requested"));
    assert.ok(decisionAudit.data.events.some(event => event.event === "tool_approved"));
    assert.equal(decisionAudit.data.events.some(event => JSON.stringify(event).includes("email.send")), false);

    pairState.pair[1].emit("message", { data: "x".repeat(512 * 1024 + 1) });
    assert.equal(pairState.pair[1].closed.code, 1009);
    assert.equal(pairState.upstream.closed.code, 1009);

    const replay = await worker.fetch(wsRequest(env.FREEDOM_APP_ORIGIN), env);
    assert.equal(replay.status, 401);
    assert.equal(pairState.upstreamCalls.length, 1);

    const queryLeak = await worker.fetch(new Request(
      "https://freedom.test/memoh/bots/bot-1/web/ws?token=must-not-appear",
      { headers: { origin: env.FREEDOM_APP_ORIGIN, upgrade: "websocket", "sec-websocket-protocol": protocols } }
    ), env);
    assert.equal(queryLeak.status, 400);

    const staleTicket = await accessRequest(env, "/memoh/ws-ticket", accessToken, {
      method: "POST", body: { botId: "bot-1" }
    });
    assert.equal(staleTicket.response.status, 200);
    const disconnected = await accessRequest(env, "/memoh/session", accessToken, { method: "DELETE" });
    assert.equal(disconnected.response.status, 200);
    const reconnected = await accessRequest(env, "/memoh/session", accessToken, {
      method: "POST", body: { username: "alice", password: "one-time-password" }
    });
    assert.equal(reconnected.response.status, 200);
    const staleProtocols = "freedom-chat-v1, freedom-auth." + staleTicket.data.ticket;
    const staleConnection = await worker.fetch(new Request(
      "https://freedom.test/memoh/bots/bot-1/web/ws",
      { headers: { origin: env.FREEDOM_APP_ORIGIN, upgrade: "websocket", "sec-websocket-protocol": staleProtocols } }
    ), env);
    assert.equal(staleConnection.status, 409);
    assert.equal(pairState.upstreamCalls.length, 1);

    const pressureTicket = await accessRequest(env, "/memoh/ws-ticket", accessToken, {
      method: "POST", body: { botId: "bot-1" }
    });
    assert.equal(pressureTicket.response.status, 200);
    const pressureProtocols = "freedom-chat-v1, freedom-auth." + pressureTicket.data.ticket;
    const pressureConnection = await worker.fetch(new Request(
      "https://freedom.test/memoh/bots/bot-1/web/ws",
      { headers: { origin: env.FREEDOM_APP_ORIGIN, upgrade: "websocket", "sec-websocket-protocol": pressureProtocols } }
    ), env);
    assert.equal(pressureConnection.status, 101);
    pairState.upstream.bufferedAmount = 1024 * 1024 + 1;
    pairState.pair[1].emit("message", { data: "backpressure-test" });
    assert.equal(pairState.pair[1].closed.code, 1013);
    assert.equal(pairState.upstream.closed.code, 1013);
    assert.equal(pairState.upstreamCalls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.Response = OriginalResponse;
    globalThis.WebSocketPair = OriginalWebSocketPair;
  }
});

test("Memoh REST bridge refreshes encrypted sessions before expiry without exposing either token", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "memoh-refresh-key", use: "sig", alg: "RS256" });
  const now = Math.floor(Date.now() / 1000);
  const accessToken = await createAccessToken(keys.privateKey, {
    iss: "https://memoh-refresh.cloudflareaccess.com",
    aud: ["memoh-refresh-audience"],
    sub: "memoh-refresh-user",
    exp: now + 300
  }, "memoh-refresh-key");
  const oldProviderToken = "server-only-expiring-memoh-token";
  const newProviderToken = "server-only-refreshed-memoh-token";
  let expectedRefreshToken = oldProviderToken;
  let rejectRefresh = false;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("/cdn-cgi/access/certs")) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    if (url === "https://memoh.example/api/auth/login") {
      return new Response(JSON.stringify({
        access_token: oldProviderToken,
        expires_at: new Date(Date.now() + 30_000).toISOString()
      }), { status: 200 });
    }
    if (url === "https://memoh.example/api/auth/refresh") {
      assert.equal(init.method, "POST");
      assert.equal(init.headers.authorization, "Bearer " + expectedRefreshToken);
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      if (rejectRefresh) return new Response("expired", { status: 401 });
      expectedRefreshToken = newProviderToken;
      return new Response(JSON.stringify({
        access_token: newProviderToken,
        expires_at: new Date(Date.now() + 60 * 60_000).toISOString()
      }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots") {
      assert.equal(init.headers.authorization, "Bearer " + newProviderToken);
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }
    throw new Error("Unexpected upstream request: " + url);
  };

  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "memoh-refresh.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "memoh-refresh-audience";
    env.MEMOH_API_BASE_URL = "https://memoh.example/api";
    env.FREEDOM_ENCRYPTION_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index + 11)));

    const connected = await accessRequest(env, "/memoh/session", accessToken, {
      method: "POST", body: { username: "alice", password: "one-time-password" }
    });
    assert.equal(connected.response.status, 200);
    const bots = await accessRequest(env, "/memoh/bots", accessToken);
    assert.equal(bots.response.status, 200);
    assert.deepEqual(bots.data.items, []);
    assert.equal(calls.filter(call => call.url.endsWith("/auth/refresh")).length, 1);
    assert.equal(JSON.stringify(bots.data).includes(oldProviderToken), false);
    assert.equal(JSON.stringify(bots.data).includes(newProviderToken), false);

    const ownerDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("memoh-refresh-user"));
    const ownerKey = [...new Uint8Array(ownerDigest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    const ownerStub = env.FREEDOM_STATE.get("user-" + ownerKey);
    const status = await accessRequest(env, "/memoh/session", accessToken);
    assert.equal(status.data.connected, true);
    const stored = await ownerStub.fetch(new Request("https://state/memoh/credential"));
    const credential = (await stored.json()).credential;
    assert.ok(credential?.envelope);
    assert.equal(Date.parse(credential.expiresAt) > Date.now(), true);
    const serialized = JSON.stringify(credential);
    assert.equal(serialized.includes(oldProviderToken), false);
    assert.equal(serialized.includes(newProviderToken), false);

    await ownerStub.fetch(new Request("https://state/memoh/credential", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...credential, expiresAt: new Date(Date.now() - 1000).toISOString() })
    }));
    rejectRefresh = true;
    const expired = await accessRequest(env, "/memoh/bots", accessToken);
    assert.equal(expired.response.status, 401);
    const cleared = await ownerStub.fetch(new Request("https://state/memoh/credential"));
    assert.equal((await cleared.json()).credential, null);
    const audit = await ownerStub.fetch(new Request("https://state/audit"));
    const auditData = await audit.json();
    assert.ok(auditData.events.some(event => event.entityType === "memoh" && event.event === "disconnected" && event.status === "expired"), JSON.stringify(auditData.events));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Memoh REST bridge proxies only typed routes with a server-held token", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "memoh-rest-key", use: "sig", alg: "RS256" });
  const now = Math.floor(Date.now() / 1000);
  const token = await createAccessToken(keys.privateKey, {
    iss: "https://memoh-rest.cloudflareaccess.com",
    aud: ["memoh-rest-audience"],
    sub: "memoh-rest-user",
    exp: now + 300
  }, "memoh-rest-key");
  const providerToken = "server-only-memoh-rest-token";
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("/cdn-cgi/access/certs")) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    if (url === "https://memoh.example/api/auth/login") {
      return new Response(JSON.stringify({ access_token: providerToken, expires_at: new Date(Date.now() + 60 * 60_000).toISOString() }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots") {
      assert.equal(init.headers.authorization, "Bearer " + providerToken);
      return new Response(JSON.stringify({ items: [{ id: "bot-1", name: "Freedom" }] }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/sessions?types=chat&limit=30") {
      assert.equal(init.headers.authorization, "Bearer " + providerToken);
      return new Response(JSON.stringify({ items: [{ id: "session-1", title: "Chat" }] }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/sessions" && init.method === "POST") {
      assert.deepEqual(JSON.parse(init.body), { title: "New conversation", channel_type: "local", type: "chat" });
      return new Response(JSON.stringify({ id: "session-2", title: "New conversation" }), { status: 201 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/messages?session_id=session-1&limit=30") {
      return new Response(JSON.stringify({ items: [{ role: "user", text: "Hello" }] }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/connectors") {
      return new Response(JSON.stringify({ items: [{ connection_id: "conn-1", enabled: true }] }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/connectors/conn-1" && init.method === "PATCH") {
      assert.deepEqual(JSON.parse(init.body), { enabled: false });
      return new Response(JSON.stringify({ enabled: false }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/connectors/conn-1/reauth") {
      return new Response(JSON.stringify({ authorization_url: "https://provider.example/oauth" }), { status: 200 });
    }
    if (url === "https://memoh.example/api/bots/bot-1/connectors/conn-1" && init.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    throw new Error("Unexpected upstream request: " + url);
  };
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "memoh-rest.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "memoh-rest-audience";
    env.MEMOH_API_BASE_URL = "https://memoh.example/api";
    env.FREEDOM_ENCRYPTION_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index)));

    const connected = await accessRequest(env, "/memoh/session", token, {
      method: "POST", body: { username: "alice", password: "one-time-password" }
    });
    assert.equal(connected.response.status, 200);

    const bots = await accessRequest(env, "/memoh/bots", token);
    assert.deepEqual(bots.data.items, [{ id: "bot-1", name: "Freedom" }]);
    assert.equal(JSON.stringify(bots.data).includes(providerToken), false);

    const sessions = await accessRequest(env, "/memoh/bots/bot-1/sessions?types=chat&limit=30", token);
    assert.equal(sessions.data.items[0].id, "session-1");

    const createdSession = await accessRequest(env, "/memoh/bots/bot-1/sessions", token, {
      method: "POST", body: { title: "New conversation", channel_type: "local", type: "chat" }
    });
    assert.equal(createdSession.response.status, 201);
    assert.equal(createdSession.data.id, "session-2");

    const messages = await accessRequest(env, "/memoh/bots/bot-1/messages?session_id=session-1&limit=30", token);
    assert.equal(messages.data.items[0].text, "Hello");

    const connectors = await accessRequest(env, "/memoh/bots/bot-1/connectors", token);
    assert.equal(connectors.data.items[0].connection_id, "conn-1");

    const toggled = await accessRequest(env, "/memoh/bots/bot-1/connectors/conn-1", token, {
      method: "PATCH", body: { enabled: false }
    });
    assert.equal(toggled.data.enabled, false);

    const reauth = await accessRequest(env, "/memoh/bots/bot-1/connectors/conn-1/reauth", token, { method: "POST" });
    assert.equal(reauth.data.authorization_url, "https://provider.example/oauth");

    const disconnected = await accessRequest(env, "/memoh/bots/bot-1/connectors/conn-1", token, { method: "DELETE" });
    assert.equal(disconnected.response.status, 200);
    assert.equal(disconnected.data.ok, true);

    const audit = await accessRequest(env, "/audit", token);
    const auditTypes = audit.data.events.map(event => event.entityType + "." + event.event);
    assert.ok(auditTypes.includes("memoh.connected"));
    assert.ok(auditTypes.includes("session.created"));
    assert.ok(auditTypes.includes("connector.updated"));
    assert.ok(auditTypes.includes("connector.reauth_requested"));
    assert.ok(auditTypes.includes("connector.disconnected"));
    assert.equal(JSON.stringify(audit.data.events).includes(providerToken), false);
    assert.equal(JSON.stringify(audit.data.events).includes("one-time-password"), false);

    const invalidQuery = await accessRequest(env, "/memoh/bots/bot-1/messages?session_id=session-1&limit=30&path=https://attacker.example", token);
    assert.equal(invalidQuery.response.status, 400);
    assert.equal(calls.some(call => call.url.includes("attacker.example")), false);

    const invalidPatch = await accessRequest(env, "/memoh/bots/bot-1/connectors/conn-1", token, {
      method: "PATCH", body: { enabled: false, url: "https://attacker.example" }
    });
    assert.equal(invalidPatch.response.status, 400);

    globalThis.fetch = async input => {
      const url = String(input);
      if (url.includes("/cdn-cgi/access/certs")) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
      if (url === "https://memoh.example/api/bots") return new Response("x".repeat(140_000), { status: 200 });
      throw new Error("Unexpected upstream request: " + url);
    };
    const oversizedBots = await accessRequest(env, "/memoh/bots", token);
    assert.equal(oversizedBots.response.status, 502);
    assert.match(oversizedBots.data.error, /Memoh could not be reached safely/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cloudflare Access mode rejects missing assertions and incomplete configuration", async () => {
  const env = environment();
  delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
  env.CF_ACCESS_TEAM_DOMAIN = "freedom-team.cloudflareaccess.com";
  env.CF_ACCESS_AUD = "freedom-app-audience";
  const missing = await worker.fetch(new Request("https://freedom.test/tasks"), env);
  assert.equal(missing.status, 401);

  delete env.CF_ACCESS_AUD;
  const partial = await worker.fetch(new Request("https://freedom.test/tasks"), env);
  assert.equal(partial.status, 503);
});

test("health distinguishes the read-only web executor from disabled side-effect execution", async () => {
  const { response, data } = await call(environment(), "/health", { token: null });
  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.executorConfigured, false); // legacy: no consequential side-effect executor
  assert.equal(data.readOnlyActionExecutorConfigured, true);
  assert.equal(data.externalSideEffectExecutorConfigured, false);
  assert.equal(data.deploymentMode, "single-user-prototype");
  assert.equal(data.multiUserReady, false);
});

test("protected routes fail closed unless single-user prototype mode is explicitly enabled", async () => {
  const env = environment();
  delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
  const { response, data } = await call(env, "/tasks");
  assert.equal(response.status, 503);
  assert.match(data.error, /single-user prototype/);
});

test("Memoh credential storage persists only an encrypted envelope and supports disconnect", async () => {
  const env = environment();
  const storage = env.FREEDOM_STATE.instance.state.storage;
  const internal = env.FREEDOM_STATE.instance;
  const credential = {
    connectedAt: new Date().toISOString(),
    envelope: {
      version: 1,
      algorithm: "A256GCM",
      iv: "dGVzdC1pdi0xMjM0NTY",
      ciphertext: "ZW5jcnlwdGVkLXRva2Vu"
    }
  };
  const stored = await internal.fetch(new Request("https://state/memoh/credential", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(credential)
  }));
  assert.equal(stored.status, 200);
  const persisted = await storage.get("memohCredential");
  assert.equal(JSON.stringify(persisted).includes("access_token"), false);
  assert.equal(persisted.envelope.ciphertext, credential.envelope.ciphertext);

  const fetched = await internal.fetch(new Request("https://state/memoh/credential"));
  assert.deepEqual((await fetched.json()).credential, {
    ...credential,
    sessionId: null,
    expiresAt: null
  });

  const disconnected = await internal.fetch(new Request("https://state/memoh/credential", { method: "DELETE" }));
  assert.equal(disconnected.status, 200);
  assert.equal(await storage.get("memohCredential"), undefined);
});

test("Memoh credential storage rejects plaintext or malformed credential records", async () => {
  const internal = environment().FREEDOM_STATE.instance;
  const invalid = await internal.fetch(new Request("https://state/memoh/credential", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseUrl: "http://memoh.example", access_token: "plaintext-token" })
  }));
  assert.equal(invalid.status, 400);
});

test("task audit events are written atomically without storing task details", async () => {
  const env = environment();
  const created = await call(env, "/tasks", {
    method: "POST", body: { title: "Private task title", details: "Sensitive task details must not enter the audit trail." }
  });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const claimed = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  await call(env, `/tasks/${created.data.task.id}/complete`, {
    method: "POST", body: { leaseToken: claimed.data.leaseToken, output: "Completed." }
  });
  const audit = await call(env, "/audit");
  assert.deepEqual(audit.data.events.map(event => event.event), ["completed", "claimed", "approved", "created"]);
  assert.equal(JSON.stringify(audit.data.events).includes("Sensitive task details"), false);
  assert.equal(JSON.stringify(audit.data.events).includes("Private task title"), false);
  const completedEvent = audit.data.events[0];
  const expectedDigest = [...new Uint8Array(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode("Completed.")
  ))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  assert.equal(completedEvent.resultSha256, expectedDigest);
  assert.equal(completedEvent.resultLength, "Completed.".length);
  assert.equal(completedEvent.attempt, 1);
  assert.ok(audit.data.events.every(event => event.entityType === "task" && event.entityId === created.data.task.id));
});

test("account data deletion is unavailable in shared-token prototype mode", async () => {
  const { response, data } = await call(environment(), "/account/data", { method: "DELETE" });
  assert.equal(response.status, 403);
  assert.match(data.error, /per-user authentication/);
});

test("protected routes reject missing server configuration", async () => {
  const { response, data } = await call(environment(null), "/tasks", { token: null });
  assert.equal(response.status, 503);
  assert.match(data.error, /FREEDOM_API_TOKEN/);
});

test("protected routes reject an invalid bearer token", async () => {
  const { response, data } = await call(environment(), "/tasks", { token: "wrong" });
  assert.equal(response.status, 401);
  assert.equal(data.error, "Unauthorized.");
});

test("task creation validates its title and creates an approval-required task", async () => {
  const env = environment();
  const invalid = await call(env, "/tasks", { method: "POST", body: {} });
  assert.equal(invalid.response.status, 400);

  const created = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Prepare a research summary", details: "Collect public sources." }
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.task.title, "Prepare a research summary");
  assert.equal(created.data.task.status, "awaiting_approval");
  assert.equal(created.data.task.approvedAt, null);

  const listed = await call(env, "/tasks");
  assert.equal(listed.response.status, 200);
  assert.equal(listed.data.tasks.length, 1);
  assert.equal(listed.data.tasks[0].id, created.data.task.id);
});

test("task idempotency keys are bounded and printable before storage", async () => {
  const env = environment();
  for (const key of ["", "two words", "x".repeat(129)]) {
    const invalid = await call(env, "/tasks", {
      method: "POST",
      body: { title: "Invalid key task" },
      extraHeaders: { "idempotency-key": key }
    });
    assert.equal(invalid.response.status, 400);
    assert.match(invalid.data.error, /Idempotency-Key must contain 1 to 128 printable ASCII characters/);
  }
  const listed = await call(env, "/tasks");
  assert.equal(listed.data.tasks.length, 0);
});

test("task idempotency keys replay only the exact original payload", async () => {
  const env = environment();
  const headers = { "idempotency-key": "freedom-task-123" };
  const first = await call(env, "/tasks", {
    method: "POST", body: { title: "Prepare notes", details: "Read-only research." }, extraHeaders: headers
  });
  assert.equal(first.response.status, 201);
  const replay = await call(env, "/tasks", {
    method: "POST", body: { title: "Prepare notes", details: "Read-only research." }, extraHeaders: headers
  });
  assert.equal(replay.response.status, 200);
  assert.equal(replay.data.idempotentReplay, true);
  assert.equal(replay.data.task.id, first.data.task.id);
  const conflict = await call(env, "/tasks", {
    method: "POST", body: { title: "Different task" }, extraHeaders: headers
  });
  assert.equal(conflict.response.status, 409);
  const listed = await call(env, "/tasks");
  assert.equal(listed.data.tasks.length, 1);
});

test("approval changes state but does not claim execution", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Approved task" } });
  const approved = await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  assert.equal(approved.response.status, 200);
  assert.equal(approved.data.task.status, "approved_waiting_for_executor");
  assert.ok(approved.data.task.approvedAt);
  assert.equal(approved.data.task.completedAt, null);

  const duplicate = await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  assert.equal(duplicate.response.status, 409);
});

test("execution fails closed if a task changes after the user approved it", async () => {
  const env = environment();
  const created = await call(env, "/tasks", {
    method: "POST", body: { title: "Send a report", details: "Draft only; do not send." }
  });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });

  // Simulate a storage mutation or future bug that changes the action payload
  // after approval. The executor must not accept the old approval.
  const storage = env.FREEDOM_STATE.instance.state.storage;
  const tasks = await storage.get("tasks");
  tasks[0].details = "Send the report to an external recipient.";
  await storage.put("tasks", tasks);

  const claim = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  assert.equal(claim.response.status, 409);
  assert.match(claim.data.error, /approve it again/);
  const listed = await call(env, "/tasks");
  assert.equal(listed.data.tasks[0].status, "awaiting_approval");
  assert.match(listed.data.tasks[0].lastError, /approve it again/);
});

test("approval digests remain server-side across task API responses", async () => {
  const env = environment();
  const created = await call(env, "/tasks", {
    method: "POST", body: { title: "Private approval metadata" }
  });
  assert.equal("approvedPayloadDigest" in created.data.task, false);

  const approved = await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  assert.equal(approved.response.status, 200);
  assert.equal("approvedPayloadDigest" in approved.data.task, false);

  const listed = await call(env, "/tasks");
  assert.equal("approvedPayloadDigest" in listed.data.tasks[0], false);

  const claimed = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  assert.equal(claimed.response.status, 200);
  assert.equal("approvedPayloadDigest" in claimed.data.task, false);
  assert.equal("leaseToken" in claimed.data.task, false);
});

test("cancellation closes an open task", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Cancel me" } });
  const cancelled = await call(env, `/tasks/${created.data.task.id}/cancel`, { method: "POST" });
  assert.equal(cancelled.response.status, 200);
  assert.equal(cancelled.data.task.status, "cancelled");
});

test("only approved tasks can be claimed and a lease can complete one local run", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Summarize a topic" } });
  const earlyClaim = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  assert.equal(earlyClaim.response.status, 409);

  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const claimed = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  assert.equal(claimed.response.status, 200);
  assert.equal(claimed.data.task.status, "running");
  assert.equal(claimed.data.task.attempts, 1);
  assert.equal(typeof claimed.data.leaseToken, "string");

  const invalid = await call(env, `/tasks/${created.data.task.id}/complete`, {
    method: "POST", body: { leaseToken: "wrong", output: "No." }
  });
  assert.equal(invalid.response.status, 409);

  const completed = await call(env, `/tasks/${created.data.task.id}/complete`, {
    method: "POST", body: { leaseToken: claimed.data.leaseToken, output: "Research summary." }
  });
  assert.equal(completed.response.status, 200);
  assert.equal(completed.data.task.status, "completed");
  assert.equal(completed.data.task.output, "Research summary.");
  assert.ok(completed.data.task.completedAt);
  assert.equal("leaseToken" in completed.data.task, false);
});


test("active execution leases can be renewed only by their current lease token", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Long local run" } });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const claimed = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  const storage = env.FREEDOM_STATE.instance.state.storage;
  const before = (await storage.get("tasks"))[0].leaseExpiresAt;
  const invalid = await call(env, `/tasks/${created.data.task.id}/renew`, { method: "POST", body: { leaseToken: "wrong" } });
  assert.equal(invalid.response.status, 409);
  const renewed = await call(env, `/tasks/${created.data.task.id}/renew`, { method: "POST", body: { leaseToken: claimed.data.leaseToken } });
  assert.equal(renewed.response.status, 200);
  assert.ok(Date.parse(renewed.data.task.leaseExpiresAt) > Date.parse(before));
  assert.equal(renewed.data.leaseToken, claimed.data.leaseToken);
  const tasks = await storage.get("tasks");
  tasks[0].leaseExpiresAt = new Date(Date.now() - 1000).toISOString();
  await storage.put("tasks", tasks);
  const expired = await call(env, `/tasks/${created.data.task.id}/renew`, { method: "POST", body: { leaseToken: claimed.data.leaseToken } });
  assert.equal(expired.response.status, 409);
});
test("failed local task execution releases its lease for a retry", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Retry me" } });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const first = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  const failed = await call(env, `/tasks/${created.data.task.id}/fail`, {
    method: "POST", body: { leaseToken: first.data.leaseToken, error: "Local model unavailable." }
  });
  assert.equal(failed.response.status, 200);
  assert.equal(failed.data.task.status, "approved_waiting_for_executor");
  assert.equal(failed.data.task.lastError, "Local model unavailable.");

  const earlyRetry = await call(env, `/tasks/${created.data.task.id}/retry`, { method: "POST" });
  assert.equal(earlyRetry.response.status, 200);
  assert.equal(earlyRetry.data.task.status, "approved_waiting_for_executor");
  assert.equal("lastError" in earlyRetry.data.task, false);
  assert.ok(earlyRetry.data.task.retryRequestedAt);
  assert.ok(await env.FREEDOM_STATE.instance.state.storage.getAlarm());

  const duplicateRetry = await call(env, `/tasks/${created.data.task.id}/retry`, { method: "POST" });
  assert.equal(duplicateRetry.response.status, 409);

  const second = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  assert.equal(second.response.status, 200);
  assert.equal(second.data.task.attempts, 2);
});

test("explicit task retry refuses payloads changed after the original approval", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Approved original task" } });
  const taskID = created.data.task.id;
  await call(env, `/tasks/${taskID}/approve`, { method: "POST" });
  const claimed = await call(env, `/tasks/${taskID}/claim`, { method: "POST" });
  await call(env, `/tasks/${taskID}/fail`, {
    method: "POST", body: { leaseToken: claimed.data.leaseToken, error: "Temporary provider outage." }
  });

  const storage = env.FREEDOM_STATE.instance.state.storage;
  const tasks = await storage.get("tasks");
  tasks[0].title = "Changed task payload";
  await storage.put("tasks", tasks);

  const retry = await call(env, `/tasks/${taskID}/retry`, { method: "POST" });
  assert.equal(retry.response.status, 409);
  assert.match(retry.data.error, /changed after approval/i);
  const stored = (await storage.get("tasks"))[0];
  assert.equal(stored.lastError, "Temporary provider outage.");
  assert.equal(stored.status, "approved_waiting_for_executor");
});

test("task execution endpoints validate result payloads", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Validate result" } });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const claimed = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  const missing = await call(env, `/tasks/${created.data.task.id}/complete`, {
    method: "POST", body: { output: "Missing lease." }
  });
  assert.equal(missing.response.status, 400);
  const tooLong = await call(env, `/tasks/${created.data.task.id}/complete`, {
    method: "POST", body: { leaseToken: claimed.data.leaseToken, output: "x".repeat(12001) }
  });
  assert.equal(tooLong.response.status, 400);
});

test("concurrent task claims are serialized and lease tokens are not exposed in listings", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Claim once" } });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const claim = () => call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  const [a, b] = await Promise.all([claim(), claim()]);
  assert.deepEqual([a.response.status, b.response.status].sort(), [200, 409]);
  const listed = await call(env, "/tasks");
  assert.equal("leaseToken" in listed.data.tasks[0], false);
  assert.equal(listed.data.tasks[0].status, "running");
});

test("expired task leases can be reclaimed but old lease tokens cannot complete", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Recover interrupted run" } });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const first = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  const storage = env.FREEDOM_STATE.instance.state.storage;
  const tasks = await storage.get("tasks");
  tasks[0].leaseExpiresAt = new Date(Date.now() - 1000).toISOString();
  await storage.put("tasks", tasks);
  const second = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  assert.equal(second.response.status, 200);
  assert.equal(second.data.task.attempts, 2);
  assert.notEqual(second.data.leaseToken, first.data.leaseToken);
  const stale = await call(env, `/tasks/${created.data.task.id}/complete`, {
    method: "POST", body: { leaseToken: first.data.leaseToken, output: "Stale result" }
  });
  assert.equal(stale.response.status, 409);
});


test("task creation rejects non-JSON content types and bodies larger than 16 KB", async () => {
  const env = environment();
  const wrongType = await worker.fetch(new Request("https://freedom.test/tasks", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.FREEDOM_API_TOKEN}`,
      "content-type": "text/plain"
    },
    body: "not json"
  }), env);
  assert.equal(wrongType.status, 415);

  const oversizedBody = JSON.stringify({ title: "Large task", details: "x".repeat(16_500) });
  const oversized = await worker.fetch(new Request("https://freedom.test/tasks", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.FREEDOM_API_TOKEN}`,
      "content-type": "application/json"
    },
    body: oversizedBody
  }), env);
  assert.equal(oversized.status, 413);
  assert.match((await oversized.json()).error, /16 KB/);
});

test("task creation rejects malformed, non-object, and out-of-range fields", async () => {
  const env = environment();
  const malformed = await worker.fetch(new Request("https://freedom.test/tasks", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.FREEDOM_API_TOKEN}`,
      "content-type": "application/json"
    },
    body: "{"
  }), env);
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /valid JSON/);

  for (const body of [null, [], "not an object", 42]) {
    const response = await call(env, "/tasks", { method: "POST", body });
    assert.equal(response.response.status, 400);
    assert.match(response.data.error, /JSON object/);
  }

  const invalidFields = [
    { title: "x".repeat(201) },
    { title: "Valid title", details: 123 },
    { title: "Valid title", details: "x".repeat(5001) }
  ];
  for (const body of invalidFields) {
    const response = await call(env, "/tasks", { method: "POST", body });
    assert.equal(response.response.status, 400);
  }

  const accepted = await call(env, "/tasks", {
    method: "POST",
    body: { title: "  Trimmed title  ", details: "" }
  });
  assert.equal(accepted.response.status, 201);
  assert.equal(accepted.data.task.title, "Trimmed title");
});

test("task creation accepts a JSON body below the 16 KB limit", async () => {
  const env = environment();
  const { response, data } = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Small task", details: "A concise task description." }
  });
  assert.equal(response.status, 201);
  assert.equal(data.task.title, "Small task");
});


test("task and heartbeat responses are not cacheable", async () => {
  const env = environment();
  const tasks = await call(env, "/tasks");
  assert.equal(tasks.response.headers.get("cache-control"), "no-store");
  const heartbeat = await call(env, "/heartbeat");
  assert.equal(heartbeat.response.headers.get("cache-control"), "no-store");
});


test("the public heartbeat route is read-only", async () => {
  const env = environment();
  const response = await worker.fetch(new Request("https://freedom.test/heartbeat", {
    method: "POST",
    headers: { authorization: `Bearer ${env.FREEDOM_API_TOKEN}` }
  }), env);
  assert.equal(response.status, 404);
});


test("task creation is idempotent when a client retries with the same key", async () => {
  const env = environment();
  const extraHeaders = { "idempotency-key": "ios-client-retry-001" };
  const first = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Create one task", details: "Original request" },
    extraHeaders
  });
  const replay = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Create one task", details: "Original request" },
    extraHeaders
  });
  assert.equal(first.response.status, 201);
  assert.equal(first.data.idempotentReplay, false);
  assert.equal(replay.response.status, 200);
  assert.equal(replay.data.idempotentReplay, true);
  assert.equal(replay.data.task.id, first.data.task.id);
  const conflictingReuse = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Different task", details: "Different payload" },
    extraHeaders
  });
  assert.equal(conflictingReuse.response.status, 409);
  assert.match(conflictingReuse.data.error, /different task payload/);
  const listed = await call(env, "/tasks");
  assert.equal(listed.data.tasks.length, 1);
});

test("task creation rejects malformed idempotency keys", async () => {
  const env = environment();
  const invalid = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Invalid key" },
    extraHeaders: { "idempotency-key": "bad key with spaces" }
  });
  assert.equal(invalid.response.status, 400);
  assert.match(invalid.data.error, /Idempotency-Key/);
});


test("simultaneous retries with one idempotency key create only one task", async () => {
  const env = environment();
  const request = () => call(env, "/tasks", {
    method: "POST",
    body: { title: "Concurrent create", details: "Same payload" },
    extraHeaders: { "idempotency-key": "concurrent-retry-1" }
  });
  const [first, second] = await Promise.all([request(), request()]);
  assert.deepEqual(
    [first.response.status, second.response.status].sort(),
    [200, 201]
  );
  assert.equal(first.data.task.id, second.data.task.id);
  const listed = await call(env, "/tasks");
  assert.equal(listed.data.tasks.length, 1);
});


test("idempotency keys that resemble object properties remain ordinary keys", async () => {
  const env = environment();
  const options = {
    method: "POST",
    body: { title: "Prototype-safe key" },
    extraHeaders: { "idempotency-key": "__proto__" }
  };
  const first = await call(env, "/tasks", options);
  const replay = await call(env, "/tasks", options);
  assert.equal(first.response.status, 201);
  assert.equal(replay.response.status, 200);
  assert.equal(replay.data.task.id, first.data.task.id);
});


test("CORS allows only the explicitly configured app origin", async () => {
  const env = environment();
  const allowed = await worker.fetch(new Request("https://freedom.test/tasks", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,content-type,idempotency-key"
    }
  }), env);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), env.FREEDOM_APP_ORIGIN);
  assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
  assert.match(allowed.headers.get("access-control-allow-headers"), /Idempotency-Key/);

  const denied = await worker.fetch(new Request("https://freedom.test/tasks", {
    method: "OPTIONS",
    headers: { origin: "https://attacker.example" }
  }), env);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);

  const health = await call(env, "/health", { token: null, origin: env.FREEDOM_APP_ORIGIN });
  assert.equal(health.response.headers.get("access-control-allow-origin"), env.FREEDOM_APP_ORIGIN);
  const taskList = await call(env, "/tasks", { origin: env.FREEDOM_APP_ORIGIN });
  assert.equal(taskList.response.headers.get("access-control-allow-origin"), env.FREEDOM_APP_ORIGIN);
  assert.equal(taskList.response.headers.get("cache-control"), "no-store");
  const foreignHealth = await call(env, "/health", { token: null, origin: "https://attacker.example" });
  assert.equal(foreignHealth.response.headers.get("access-control-allow-origin"), null);
});


test("concurrent approvals are serialized and only one request succeeds", async () => {
  const env = environment();
  const created = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Approve exactly once" }
  });
  const approve = () => call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const [first, second] = await Promise.all([approve(), approve()]);
  assert.deepEqual(
    [first.response.status, second.response.status].sort(),
    [200, 409]
  );
  const listed = await call(env, "/tasks");
  assert.equal(listed.data.tasks[0].status, "approved_waiting_for_executor");
  assert.ok(listed.data.tasks[0].approvedAt);
});


test("CORS preflight is restricted to route-specific methods and approved headers", async () => {
  const env = environment();
  const deniedMethod = await worker.fetch(new Request("https://freedom.test/tasks/task-1/approve", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "GET"
    }
  }), env);
  assert.equal(deniedMethod.status, 405);

  const deniedHeader = await worker.fetch(new Request("https://freedom.test/tasks", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,x-unapproved-header"
    }
  }), env);
  assert.equal(deniedHeader.status, 403);

  const actionCreate = await worker.fetch(new Request("https://freedom.test/actions", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type"
    }
  }), env);
  assert.equal(actionCreate.status, 204);
  assert.match(actionCreate.headers.get("access-control-allow-methods"), /POST/);

  const actionApprove = await worker.fetch(new Request("https://freedom.test/actions/action-1/approve", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type"
    }
  }), env);
  assert.equal(actionApprove.status, 204);

  const deleteAllowed = await worker.fetch(new Request("https://freedom.test/account/data", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "DELETE"
    }
  }), env);
  assert.equal(deleteAllowed.status, 204);
  assert.equal(deleteAllowed.headers.get("access-control-allow-credentials"), "true");
  assert.match(deleteAllowed.headers.get("access-control-allow-methods"), /DELETE/);

  const memohPatch = await worker.fetch(new Request("https://freedom.test/memoh/bots/bot-1/connectors/conn-1", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "PATCH",
      "access-control-request-headers": "content-type"
    }
  }), env);
  assert.equal(memohPatch.status, 204);
  assert.match(memohPatch.headers.get("access-control-allow-methods"), /PATCH/);

  const arbitraryMemohPath = await worker.fetch(new Request("https://freedom.test/memoh/proxy/https://attacker.example", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "GET"
    }
  }), env);
  assert.equal(arbitraryMemohPath.status, 404);

  const heartbeatWrite = await worker.fetch(new Request("https://freedom.test/heartbeat", {
    method: "OPTIONS",
    headers: {
      origin: env.FREEDOM_APP_ORIGIN,
      "access-control-request-method": "POST"
    }
  }), env);
  assert.equal(heartbeatWrite.status, 405);
});


test("Firebase identities partition tasks per verified email user", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "firebase-worker-key", use: "sig", alg: "RS256" });
  globalThis.fetch = async input => {
    assert.equal(String(input), "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    delete env.FREEDOM_API_TOKEN;
    env.FIREBASE_PROJECT_ID = "freedom-test-12345";
    env.FIREBASE_ALLOWED_EMAILS = "firebase-alice@example.test,firebase-bob@example.test";
    const now = Math.floor(Date.now() / 1000);
    const firebaseToken = async uid => createAccessToken(keys.privateKey, {
      iss: "https://securetoken.google.com/freedom-test-12345",
      aud: "freedom-test-12345",
      sub: uid,
      user_id: uid,
      email: uid + "@example.test",
      email_verified: true,
      iat: now - 10,
      auth_time: now - 20,
      exp: now + 3500,
      firebase: { sign_in_provider: "password" }
    }, "firebase-worker-key");
    const alice = await firebaseToken("firebase-alice");
    const bob = await firebaseToken("firebase-bob");
    const request = async (path, token, { method = "GET", body, origin = env.FREEDOM_APP_ORIGIN } = {}) => {
      const headers = { authorization: "Bearer " + token, origin };
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await worker.fetch(new Request("https://freedom.test" + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body)
      }), env);
      return { response, data: response.status === 204 ? null : await response.json() };
    };
    const health = await worker.fetch(new Request("https://freedom.test/health"), env);
    const healthData = await health.json();
    assert.equal(healthData.deploymentMode, "firebase-per-user");
    assert.equal(healthData.taskApiUserIsolationConfigured, true);

    const aliceCreated = await request("/tasks", alice, { method: "POST", body: { title: "Alice Firebase task" } });
    const bobCreated = await request("/tasks", bob, { method: "POST", body: { title: "Bob Firebase task" } });
    assert.equal(aliceCreated.response.status, 201);
    assert.equal(bobCreated.response.status, 201);
    assert.deepEqual((await request("/tasks", alice)).data.tasks.map(task => task.title), ["Alice Firebase task"]);
    assert.deepEqual((await request("/tasks", bob)).data.tasks.map(task => task.title), ["Bob Firebase task"]);

    const unlisted = await createAccessToken(keys.privateKey, {
      iss: "https://securetoken.google.com/freedom-test-12345",
      aud: "freedom-test-12345",
      sub: "unlisted-user",
      user_id: "unlisted-user",
      email: "outsider@example.test",
      email_verified: true,
      iat: now - 10, auth_time: now - 20, exp: now + 3500,
      firebase: { sign_in_provider: "password" }
    }, "firebase-worker-key");
    const denied = await request("/tasks", unlisted);
    assert.equal(denied.response.status, 403);
    assert.match(denied.data.error, /access list/);

    const unverified = await createAccessToken(keys.privateKey, {
      iss: "https://securetoken.google.com/freedom-test-12345",
      aud: "freedom-test-12345",
      sub: "unverified-user",
      user_id: "unverified-user",
      email: "unverified@example.test",
      email_verified: false,
      iat: now - 10, auth_time: now - 20, exp: now + 3500,
      firebase: { sign_in_provider: "password" }
    }, "firebase-worker-key");
    assert.equal((await request("/tasks", unverified)).response.status, 401);
    assert.equal((await request("/tasks", alice, { method: "POST", body: { title: "Bad origin" }, origin: "https://attacker.example" })).response.status, 403);

    const preflight = await worker.fetch(new Request("https://freedom.test/account/export", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization"
      }
    }), env);
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), env.FREEDOM_APP_ORIGIN);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Firebase-authenticated cloud agent chat stores private history per user", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "firebase-agent-key", use: "sig", alg: "RS256" });
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    delete env.FREEDOM_API_TOKEN;
    env.FIREBASE_PROJECT_ID = "freedom-test-12345";
    env.FIREBASE_ALLOWED_EMAILS = "agent-user@example.test,other-user@example.test";
    env.AI = { async run(model, options) {
      if (model === "@cf/black-forest-labs/flux-1-schnell") {
        assert.deepEqual(options, { prompt: "A red fox in a snowy forest", steps: 4 });
        return { image: "aGVsbG8=" };
      }
      assert.equal(model, "@cf/zai-org/glm-4.7-flash");
      assert.ok(Array.isArray(options.messages));
      return { choices: [{ message: { role: "assistant", content: "Hello from Project Freedom's cloud agent." } }] };
    } };
    const now = Math.floor(Date.now() / 1000);
    const token = await createAccessToken(keys.privateKey, {
      iss: "https://securetoken.google.com/freedom-test-12345",
      aud: "freedom-test-12345",
      sub: "agent-user",
      user_id: "agent-user",
      email: "agent-user@example.test",
      email_verified: true,
      iat: now - 10,
      auth_time: now - 20,
      exp: now + 3500,
      firebase: { sign_in_provider: "password" }
    }, "firebase-agent-key");
    const call = async (path, { method = "GET", body } = {}) => {
      const headers = { authorization: "Bearer " + token, origin: env.FREEDOM_APP_ORIGIN };
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await worker.fetch(new Request("https://freedom.test" + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body)
      }), env);
      return { response, data: response.status === 204 ? null : await response.json() };
    };
    const chat = await call("/agent/chat", { method: "POST", body: { message: "Hello" } });
    assert.equal(chat.response.status, 200);
    assert.equal(chat.data.reply, "Hello from Project Freedom's cloud agent.");
    assert.equal(chat.data.model, "@cf/zai-org/glm-4.7-flash");

    let hostedImageCalls = 0;
    const originalAI = env.AI;
    env.AI = { async run(...args) { hostedImageCalls++; return originalAI.run(...args); } };
    const noOptIn = await call("/agent/image", { method: "POST", body: { prompt: "A red fox in a snowy forest" } });
    assert.equal(noOptIn.response.status, 400);
    assert.equal(hostedImageCalls, 0);
    const image = await call("/agent/image", { method: "POST", body: { prompt: "A red fox in a snowy forest", allowHostedProvider: true } });
    assert.equal(image.response.status, 200);
    assert.equal(image.data.model, "@cf/black-forest-labs/flux-1-schnell");
    assert.equal(image.data.dataUri, "data:image/jpeg;base64,aGVsbG8=");
    for (let index = 0; index < 4; index++) {
      const additional = await call("/agent/image", { method: "POST", body: { prompt: "A red fox in a snowy forest", allowHostedProvider: true } });
      assert.equal(additional.response.status, 200);
    }
    const rateLimited = await call("/agent/image", { method: "POST", body: { prompt: "A red fox in a snowy forest", allowHostedProvider: true } });
    assert.equal(rateLimited.response.status, 429);

    const invalidImage = await call("/agent/image", { method: "POST", body: { prompt: "x", allowHostedProvider: true } });
    assert.equal(invalidImage.response.status, 400);

    const history = await call("/agent/history");
    assert.deepEqual(history.data.messages.map(item => item.role), ["user", "assistant"]);
    assert.equal(history.data.messages[0].content, "Hello");

    const emptyConversation = await call("/agent/history", {
      method: "POST",
      body: { conversationId: "empty_thread", messages: [] }
    });
    assert.equal(emptyConversation.response.status, 200);
    assert.equal(emptyConversation.data.conversation.id, "empty_thread");
    const firstEmptyThreadMessage = await call("/agent/chat", {
      method: "POST",
      body: { message: "First message after creating a blank chat", conversationId: "empty_thread" }
    });
    assert.equal(firstEmptyThreadMessage.response.status, 200);

    const secondChat = await call("/agent/chat", {
      method: "POST",
      body: { message: "A separate conversation", conversationId: "thread_2" }
    });
    assert.equal(secondChat.response.status, 200);
    const defaultHistory = await call("/agent/history");
    assert.equal(defaultHistory.data.messages[0].content, "Hello", "the default conversation must remain unchanged");
    const secondHistory = await call("/agent/history?conversationId=thread_2");
    assert.equal(secondHistory.data.messages[0].content, "A separate conversation");
    const conversations = await call("/agent/conversations");
    assert.deepEqual(conversations.data.conversations.map(item => item.id).sort(), ["default", "empty_thread", "thread_2"]);
    assert.equal(conversations.data.conversations.find(item => item.id === "thread_2").title, "A separate conversation");
    assert.equal(conversations.data.conversations.find(item => item.id === "empty_thread").title,
      "First message after creating a blank chat", "the initial placeholder title should be replaced after the first message");
    const invalidConversation = await call("/agent/chat", {
      method: "POST",
      body: { message: "Bad ID", conversationId: "../other-user" }
    });
    assert.equal(invalidConversation.response.status, 400);

    const otherUserToken = await createAccessToken(keys.privateKey, {
      iss: "https://securetoken.google.com/freedom-test-12345",
      aud: "freedom-test-12345",
      sub: "other-user",
      user_id: "other-user",
      email: "other-user@example.test",
      email_verified: true,
      iat: now - 10,
      auth_time: now - 20,
      exp: now + 3500,
      firebase: { sign_in_provider: "password" }
    }, "firebase-agent-key");
    const otherUserHistoryResponse = await worker.fetch(new Request("https://freedom.test/agent/history?conversationId=thread_2", {
      headers: { authorization: "Bearer " + otherUserToken, origin: env.FREEDOM_APP_ORIGIN }
    }), env);
    assert.equal(otherUserHistoryResponse.status, 200);
    assert.deepEqual((await otherUserHistoryResponse.json()).messages, [],
      "a different authenticated account must never see another user's conversation");
    const otherUserListResponse = await worker.fetch(new Request("https://freedom.test/agent/conversations", {
      headers: { authorization: "Bearer " + otherUserToken, origin: env.FREEDOM_APP_ORIGIN }
    }), env);
    assert.deepEqual((await otherUserListResponse.json()).conversations, []);

    const exported = await call("/account/export");
    assert.equal(exported.data.agentMessages.length, 2);
    assert.equal(exported.data.agentConversations.length, 3);
    assert.equal(exported.data.agentConversations.find(item => item.id === "thread_2").messages[0].content, "A separate conversation");
    assert.deepEqual(exported.data.agentNotes, []);

    const longMessage = "A".repeat(10_000);
    const longChat = await call("/agent/chat", { method: "POST", body: { message: longMessage } });
    assert.equal(longChat.response.status, 200);
    const longHistory = await call("/agent/history");
    assert.equal(longHistory.data.messages.at(-2).content.length, 10_000);
    const secondHistoryAfterLongChat = await call("/agent/history?conversationId=thread_2");
    assert.equal(secondHistoryAfterLongChat.data.messages[0].content, "A separate conversation",
      "long messages in one thread must not leak into another thread");
    const tooLong = await call("/agent/chat", { method: "POST", body: { message: "A".repeat(12_001) } });
    assert.equal(tooLong.response.status, 400);

    const deletedConversation = await call("/agent/conversations/thread_2", { method: "DELETE" });
    assert.equal(deletedConversation.response.status, 200);
    const deletedHistory = await call("/agent/history?conversationId=thread_2");
    assert.deepEqual(deletedHistory.data.messages, []);
    const afterDeleteList = await call("/agent/conversations");
    assert.ok(!afterDeleteList.data.conversations.some(item => item.id === "thread_2"));
    const deleteMissing = await call("/agent/conversations/not_found", { method: "DELETE" });
    assert.equal(deleteMissing.response.status, 404);

    const imagePreflight = await worker.fetch(new Request("https://freedom.test/agent/image", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type"
      }
    }), env);
    assert.equal(imagePreflight.status, 204);

    const historyPreflight = await worker.fetch(new Request("https://freedom.test/agent/history", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type"
      }
    }), env);
    assert.equal(historyPreflight.status, 204);
    assert.match(historyPreflight.headers.get("access-control-allow-methods") || "", /GET, POST/);
    const deletePreflight = await worker.fetch(new Request("https://freedom.test/agent/conversations/thread_2", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "DELETE",
        "access-control-request-headers": "authorization"
      }
    }), env);
    assert.equal(deletePreflight.status, 204);
    assert.match(deletePreflight.headers.get("access-control-allow-methods") || "", /DELETE/);

    const conversationsPreflight = await worker.fetch(new Request("https://freedom.test/agent/conversations", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization"
      }
    }), env);
    assert.equal(conversationsPreflight.status, 204);

    const preflight = await worker.fetch(new Request("https://freedom.test/agent/chat", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type"
      }
    }), env);
    assert.equal(preflight.status, 204);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("approved tasks execute in the background through a Durable Object alarm", async () => {
  let modelCalls = 0;
  const namespace = new MemoryNamespace({
    AI: { async run(model, options) {
      modelCalls++;
      assert.equal(model, "@cf/zai-org/glm-4.7-flash");
      assert.ok(options.messages.some(item => item.role === "user" && item.content.includes("Complete this user-approved task")));
      return { choices: [{ message: { role: "assistant", content: "Background research is complete." } }] };
    } }
  });
  const state = namespace.instance;
  const createdResponse = await state.fetch(new Request("https://state/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Research the moon", details: "Find three facts about the Moon." })
  }));
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  const taskId = created.task.id;

  const approvedResponse = await state.fetch(new Request("https://state/tasks/" + taskId + "/approve", { method: "POST" }));
  assert.equal(approvedResponse.status, 200);
  assert.ok(await state.state.storage.getAlarm());

  await state.alarm();
  const tasksResponse = await state.fetch(new Request("https://state/tasks"));
  const tasks = await tasksResponse.json();
  assert.equal(modelCalls, 1);
  assert.equal(tasks.tasks[0].status, "completed");
  assert.equal(tasks.tasks[0].output, "Background research is complete.");
  assert.equal(await state.state.storage.getAlarm(), null);
});


test("background executor runs at most two approved tasks concurrently and drains the queue", async () => {
  let modelCalls = 0;
  let activeCalls = 0;
  let maxActiveCalls = 0;
  const namespace = new MemoryNamespace({
    AI: { async run() {
      modelCalls++;
      activeCalls++;
      maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
      await new Promise(resolve => setTimeout(resolve, 5));
      activeCalls--;
      return { choices: [{ message: { role: "assistant", content: "Background task complete." } }] };
    } }
  });
  const state = namespace.instance;
  for (const title of ["First parallel task", "Second parallel task", "Third queued task"]) {
    const response = await state.fetch(new Request("https://state/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, details: "Complete this independent task." })
    }));
    assert.equal(response.status, 201);
    const data = await response.json();
    const approved = await state.fetch(new Request("https://state/tasks/" + data.task.id + "/approve", { method: "POST" }));
    assert.equal(approved.status, 200);
  }

  const before = await state.fetch(new Request("https://state/tasks"));
  const beforeData = await before.json();
  assert.equal(beforeData.tasks.filter(task => task.status === "approved_waiting_for_executor").length, 3);

  await state.alarm();
  let response = await state.fetch(new Request("https://state/tasks"));
  let data = await response.json();
  assert.equal(modelCalls, 2, "the first two tasks should run in the first batch");
  assert.equal(maxActiveCalls, 2, "the two background tasks should overlap");
  assert.equal(data.tasks.filter(task => task.status === "completed").length, 2);
  assert.equal(data.tasks.filter(task => task.status === "approved_waiting_for_executor").length, 1);
  assert.ok(await state.state.storage.getAlarm(), "the remaining approved task should be scheduled");

  await state.alarm();
  response = await state.fetch(new Request("https://state/tasks"));
  data = await response.json();
  assert.equal(modelCalls, 3);
  assert.equal(data.tasks.filter(task => task.status === "completed").length, 3);
  assert.equal(await state.state.storage.getAlarm(), null);
});

test("failed background tasks record an error and do not retry in a loop", async () => {
  let modelCalls = 0;
  const namespace = new MemoryNamespace({
    AI: { async run() {
      modelCalls++;
      throw new Error("Daily free AI quota reached.");
    } }
  });
  const state = namespace.instance;
  const created = await state.fetch(new Request("https://state/tasks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Research a topic", details: "Search for current information." })
  }));
  const { task } = await created.json();
  await state.fetch(new Request("https://state/tasks/" + task.id + "/approve", { method: "POST" }));
  await state.alarm();
  const response = await state.fetch(new Request("https://state/tasks"));
  const data = await response.json();
  assert.equal(modelCalls, 1);
  assert.equal(data.tasks[0].status, "approved_waiting_for_executor");
  assert.match(data.tasks[0].lastError, /quota/);
  assert.equal(data.tasks[0].attempts, 1);
  assert.equal(data.tasks[0].automaticRetries, 1);
  assert.ok(Date.parse(data.tasks[0].retryAt) > Date.now());
  assert.equal(await state.state.storage.getAlarm(), Date.parse(data.tasks[0].retryAt));
});


test("improvement proposals are exposed only through per-user authenticated namespaces", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "improvement-key", use: "sig", alg: "RS256" });
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "freedom-improvements.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "freedom-improvements-audience";
    const now = Math.floor(Date.now() / 1000);
    const makeToken = userId => createAccessToken(keys.privateKey, {
      iss: "https://freedom-improvements.cloudflareaccess.com",
      aud: ["freedom-improvements-audience"],
      sub: userId,
      exp: now + 300
    }, "improvement-key");
    const alice = await makeToken("improvement-user-alice");
    const bob = await makeToken("improvement-user-bob");
    const missing = await worker.fetch(new Request("https://freedom.test/improvements", {
      headers: { origin: env.FREEDOM_APP_ORIGIN }
    }), env);
    assert.equal(missing.status, 401);
    const aliceList = await accessRequest(env, "/improvements", alice);
    const bobList = await accessRequest(env, "/improvements", bob);
    assert.equal(aliceList.response.status, 200);
    assert.equal(bobList.response.status, 200);
    assert.deepEqual(aliceList.data.improvements, []);
    assert.deepEqual(bobList.data.improvements, []);
    const preflight = await worker.fetch(new Request("https://freedom.test/improvements", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization"
      }
    }), env);
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-methods"), /GET/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("code patch candidates are private to each authenticated user and CORS allows read-only listing", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "code-patch-key", use: "sig", alg: "RS256" });
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    env.CF_ACCESS_TEAM_DOMAIN = "freedom-code-patches.cloudflareaccess.com";
    env.CF_ACCESS_AUD = "freedom-code-patches-audience";
    const now = Math.floor(Date.now() / 1000);
    const token = await createAccessToken(keys.privateKey, {
      iss: "https://freedom-code-patches.cloudflareaccess.com",
      aud: ["freedom-code-patches-audience"],
      sub: "code-patch-user",
      exp: now + 300
    }, "code-patch-key");
    const missing = await worker.fetch(new Request("https://freedom.test/code-patches", {
      headers: { origin: env.FREEDOM_APP_ORIGIN }
    }), env);
    assert.equal(missing.status, 401);
    const listed = await accessRequest(env, "/code-patches", token);
    assert.equal(listed.response.status, 200);
    assert.deepEqual(listed.data.codePatches, []);
    const preflight = await worker.fetch(new Request("https://freedom.test/code-patches", {
      method: "OPTIONS",
      headers: {
        origin: env.FREEDOM_APP_ORIGIN,
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization"
      }
    }), env);
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-methods"), /GET/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("isolated code patch queue validates, leases once, and completes candidates", async () => {
  const env = environment();
  const queue = env.FREEDOM_STATE.get(env.FREEDOM_STATE.idFromName("automation-code-patch-queue"));
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const ownerNamespace = "user-" + "a".repeat(64);
  const patch = [
    "diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md",
    "index 1111111..2222222 100644",
    "--- a/docs/AUTONOMOUS-CODING.md",
    "+++ b/docs/AUTONOMOUS-CODING.md",
    "@@ -1 +1 @@",
    "-const answer = 1;",
    "+const answer = 2;",
    ""
  ].join("\n");
  const enqueue = await queue.fetch(new Request("https://state/automation/code-patches/enqueue", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, ownerNamespace, title: "Test candidate", summary: "A safe test candidate.", patch, paths: ["docs/AUTONOMOUS-CODING.md"] })
  }));
  assert.equal(enqueue.status, 201);
  const claim = await queue.fetch(new Request("https://state/automation/code-patches/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runnerRunId: "run-123" }) }));
  const claimed = await claim.json();
  assert.equal(claimed.candidate.id, id);
  assert.equal(claimed.candidate.status, "validating");
  assert.equal(claimed.candidate.patch, patch);
  const secondClaim = await queue.fetch(new Request("https://state/automation/code-patches/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runnerRunId: "run-123" }) }));
  assert.equal((await secondClaim.json()).candidate, null);
  const wrongRun = await queue.fetch(new Request("https://state/automation/code-patches/complete", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, leaseToken: claimed.candidate.leaseToken, runnerRunId: "another-run",
      status: "pull_request_opened", message: "Wrong run." })
  }));
  assert.equal(wrongRun.status, 409);
  const complete = await queue.fetch(new Request("https://state/automation/code-patches/complete", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, leaseToken: claimed.candidate.leaseToken, runnerRunId: "run-123", status: "pull_request_opened",
      message: "Checks passed.", pullRequestUrl: "https://github.com/NappyHammer/project-freedom/pull/99",
      workflowRunUrl: "https://github.com/NappyHammer/project-freedom/actions/runs/12345" })
  }));
  const outcome = await complete.json();
  assert.equal(complete.status, 200);
  assert.equal(outcome.status, "pull_request_opened");
  assert.equal(outcome.ownerNamespace, ownerNamespace);
  assert.equal(outcome.workflowRunUrl, "https://github.com/NappyHammer/project-freedom/actions/runs/12345");

  const owner = env.FREEDOM_STATE.get(env.FREEDOM_STATE.idFromName(ownerNamespace));
  const privateCreate = await owner.fetch(new Request("https://state/code-patches", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Private status test", summary: "Check status links.", patch, paths: ["docs/AUTONOMOUS-CODING.md"] })
  }));
  const privateCandidate = await privateCreate.json();
  assert.equal(privateCreate.status, 201);
  const statusUpdate = await owner.fetch(new Request("https://state/code-patches/" + privateCandidate.candidate.id + "/status", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "validation_failed", message: "See workflow run.", workflowRunUrl: "https://github.com/NappyHammer/project-freedom/actions/runs/12345" })
  }));
  assert.equal(statusUpdate.status, 200);
  const privateList = await owner.fetch(new Request("https://state/code-patches", { method: "GET" }));
  const listed = await privateList.json();
  assert.equal(listed.codePatches[0].workflowRunUrl, "https://github.com/NappyHammer/project-freedom/actions/runs/12345");
});

test("isolated code patch queue rejects protected paths and rate-limits each account", async () => {
  const env = environment();
  const queue = env.FREEDOM_STATE.get(env.FREEDOM_STATE.idFromName("automation-code-patch-queue"));
  const ownerNamespace = "user-" + "b".repeat(64);
  const makePatch = path => [
    `diff --git a/${path} b/${path}`, "--- /dev/null", `+++ b/${path}`, "@@ -0,0 +1 @@", "+content", ""
  ].join("\n");
  for (const path of ["app.js", "index.html", "styles.css", "model-worker.js", "tests/safety-policy.test.js", "backend/src/worker.js", "backend/src/worker.test.js", "backend/src/auth.test.js"]) {
    const bad = await queue.fetch(new Request("https://state/automation/code-patches/enqueue", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: crypto.randomUUID(), ownerNamespace, title: "Protected", summary: "Must fail.", patch: makePatch(path), paths: [path] })
    }));
    assert.equal(bad.status, 400, path);
  }
  for (let index = 0; index < 3; index++) {
    const response = await queue.fetch(new Request("https://state/automation/code-patches/enqueue", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: crypto.randomUUID(), ownerNamespace, title: "Allowed", summary: "Safe.", patch: makePatch("docs/AUTONOMOUS-CODING.md"), paths: ["docs/AUTONOMOUS-CODING.md"] })
    }));
    assert.equal(response.status, 201);
  }
  const limited = await queue.fetch(new Request("https://state/automation/code-patches/enqueue", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: crypto.randomUUID(), ownerNamespace, title: "Rate limited", summary: "Safe.", patch: makePatch("docs/AUTONOMOUS-CODING.md"), paths: ["docs/AUTONOMOUS-CODING.md"] })
  }));
  assert.equal(limited.status, 429);
});

test("automation queue endpoints reject callers without GitHub Actions OIDC", async () => {
  const env = environment();
  const response = await worker.fetch(new Request("https://freedom.test/automation/code-patches/claim", {
    method: "POST", headers: { authorization: "Bearer forged-token" }
  }), env);
  assert.equal(response.status, 401);
});


test("automation queue consumes each GitHub OIDC token identifier only once", async () => {
  const env = environment();
  const queue = env.FREEDOM_STATE.get(env.FREEDOM_STATE.idFromName("automation-code-patch-queue"));
  const body = { jti: "unique-runner-token-id", expiresAt: Date.now() + 5 * 60 * 1000 };
  const first = await queue.fetch(new Request("https://state/automation/oidc/consume", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  }));
  assert.equal(first.status, 200);
  const replay = await queue.fetch(new Request("https://state/automation/oidc/consume", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  }));
  assert.equal(replay.status, 409);
});


test("isolated candidate queue rejects multiline pull request titles", async () => {
  const env = environment();
  const queue = env.FREEDOM_STATE.get(env.FREEDOM_STATE.idFromName("automation-code-patch-queue"));
  const patch = ["diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md", "index 1111111..2222222 100644", "--- a/docs/AUTONOMOUS-CODING.md", "+++ b/docs/AUTONOMOUS-CODING.md", "@@ -1 +1 @@", "-const answer = 1;", "+const answer = 2;", ""].join("\n");
  const response = await queue.fetch(new Request("https://state/automation/code-patches/enqueue", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: crypto.randomUUID(), ownerNamespace: "user-" + "c".repeat(64),
      title: "Unsafe\nworkflow title", summary: "Safe summary.", patch, paths: ["docs/AUTONOMOUS-CODING.md"] })
  }));
  assert.equal(response.status, 400);
});


test("isolated candidate queue rejects mismatched diff file markers", async () => {
  const env = environment();
  const queue = env.FREEDOM_STATE.get(env.FREEDOM_STATE.idFromName("automation-code-patch-queue"));
  const patch = ["diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md", "index 1111111..2222222 100644", "--- a/backend/src/worker.js", "+++ b/backend/src/worker.js", "@@ -1 +1 @@", "-const answer = 1;", "+const answer = 2;", ""].join("\n");
  const response = await queue.fetch(new Request("https://state/automation/code-patches/enqueue", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: crypto.randomUUID(), ownerNamespace: "user-" + "d".repeat(64),
      title: "Redirected path", summary: "Must fail.", patch, paths: ["docs/AUTONOMOUS-CODING.md"] })
  }));
  assert.equal(response.status, 400);
});


test("native clients without a browser Origin reach the Firebase-authenticated API", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "firebase-native-key", use: "sig", alg: "RS256" });
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  // Earlier tests in this file warm the shared JWKS cache with other keys. Shift
  // the clock past the unknown-kid refresh cooldown so this test fetches its own.
  const realNow = Date.now;
  Date.now = () => realNow() + 120_000;
  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    delete env.FREEDOM_API_TOKEN;
    env.FIREBASE_PROJECT_ID = "freedom-test-12345";
    env.FIREBASE_ALLOWED_EMAILS = "native-user@example.test";
    env.AI = { async run() {
      return { choices: [{ message: { role: "assistant", content: "Hello from the native client." } }] };
    } };
    const now = Math.floor(Date.now() / 1000);
    const token = await createAccessToken(keys.privateKey, {
      iss: "https://securetoken.google.com/freedom-test-12345",
      aud: "freedom-test-12345",
      sub: "native-user",
      user_id: "native-user",
      email: "native-user@example.test",
      email_verified: true,
      iat: now - 10,
      auth_time: now - 20,
      exp: now + 3500,
      firebase: { sign_in_provider: "apple.com" }
    }, "firebase-native-key");
    // A native URLSession request carries no Origin header.
    const nativeCall = async (path, { method = "GET", body, headers = {} } = {}) => {
      const requestHeaders = { authorization: "Bearer " + token, ...headers };
      if (body !== undefined) requestHeaders["content-type"] = "application/json";
      const response = await worker.fetch(new Request("https://freedom.test" + path, {
        method, headers: requestHeaders, body: body === undefined ? undefined : JSON.stringify(body)
      }), env);
      return { response, data: await response.json() };
    };

    const chat = await nativeCall("/agent/chat", { method: "POST", body: { message: "Hello from iPhone" } });
    assert.equal(chat.response.status, 200);
    assert.equal(chat.data.reply, "Hello from the native client.");
    assert.equal(chat.response.headers.get("access-control-allow-origin"), null);

    const history = await nativeCall("/agent/history");
    assert.equal(history.response.status, 200);
    assert.deepEqual(history.data.messages, [
      { role: "user", content: "Hello from iPhone" },
      { role: "assistant", content: "Hello from the native client." }
    ]);

    const rejectedOrigin = await nativeCall("/agent/chat", {
      method: "POST",
      body: { message: "Hello" },
      headers: { origin: "https://attacker.example" }
    });
    assert.equal(rejectedOrigin.response.status, 403);
    assert.match(rejectedOrigin.data.error, /origin/i);

    const noToken = await worker.fetch(new Request("https://freedom.test/agent/history"), env);
    assert.equal(noToken.status, 401);

    const emptyOrigin = await nativeCall("/agent/history", { headers: { origin: "" } });
    assert.equal(emptyOrigin.response.status, 403);
  } finally {
    Date.now = realNow;
    globalThis.fetch = originalFetch;
  }
});

test("cloud conversation storage refuses overflow instead of silently pruning older chats", async () => {
  const state = new MemoryNamespace().instance;
  for (let index = 0; index < 50; index++) {
    const response = await state.fetch(new Request("https://state/agent/history", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "thread_" + index, messages: [] })
    }));
    assert.equal(response.status, 200);
  }
  const overflow = await state.fetch(new Request("https://state/agent/history", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId: "thread_overflow", messages: [] })
  }));
  assert.equal(overflow.status, 409);
  const listed = await state.fetch(new Request("https://state/agent/conversations"));
  const conversations = await listed.json();
  assert.equal(conversations.conversations.length, 50);
  assert.ok(conversations.conversations.some(item => item.id === "thread_0"));
});


test("Durable Object alarms recover expired leases and stop after bounded automatic retries", async () => {
  const storage = new MemoryStorage();
  const state = new FreedomState({ storage }, {});
  const createdResponse = await state.fetch(new Request("https://state/tasks", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Recover and retry safely" })
  }));
  const created = await createdResponse.json();
  await state.fetch(new Request("https://state/tasks/" + created.task.id + "/approve", { method: "POST" }));

  // No AI binding is configured in this fixture, so each run fails deterministically.
  await state.alarm();
  let task = (await storage.get("tasks"))[0];
  assert.equal(task.status, "approved_waiting_for_executor");
  assert.equal(task.attempts, 1);
  assert.equal(task.automaticRetries, 1);
  assert.ok(Date.parse(task.retryAt) > Date.now());
  assert.ok(await storage.getAlarm());

  task.retryAt = new Date(Date.now() - 1000).toISOString();
  await storage.put("tasks", [task]);
  await state.alarm();
  task = (await storage.get("tasks"))[0];
  assert.equal(task.status, "approved_waiting_for_executor");
  assert.equal(task.attempts, 2);
  assert.equal(task.automaticRetries, 2);

  task.retryAt = new Date(Date.now() - 1000).toISOString();
  await storage.put("tasks", [task]);
  await state.alarm();
  task = (await storage.get("tasks"))[0];
  assert.equal(task.status, "failed");
  assert.equal(task.attempts, 3);
  assert.equal(task.automaticRetries, 2);
  assert.ok(task.failedAt);
  assert.equal(task.retryAt, undefined);
  assert.equal(await storage.getAlarm(), null);

  const audit = await (await state.fetch(new Request("https://state/audit"))).json();
  const failures = audit.events.filter(event => event.entityId === created.task.id && event.event === "failed");
  assert.equal(failures.length, 3);
  assert.equal(failures.filter(event => event.terminal === true).length, 1);
});

test("stale and legacy approvals return to awaiting approval without a repeating alarm", async () => {
  for (const mutation of ["legacy", "changed-payload", "expired-lease"]) {
    const storage = new MemoryStorage();
    const state = new FreedomState({ storage }, {});
    const createdResponse = await state.fetch(new Request("https://state/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Approval recovery " + mutation, details: "Original details." })
    }));
    const created = await createdResponse.json();
    await state.fetch(new Request("https://state/tasks/" + created.task.id + "/approve", { method: "POST" }));

    const tasks = await storage.get("tasks");
    if (mutation === "legacy") {
      delete tasks[0].approvedPayloadDigest;
    } else {
      tasks[0].details = "Changed after approval.";
      if (mutation === "expired-lease") {
        tasks[0].status = "running";
        tasks[0].leaseToken = "expired-lease-token";
        tasks[0].leaseExpiresAt = new Date(Date.now() - 1000).toISOString();
      }
    }
    await storage.put("tasks", tasks);

    const claim = await state.fetch(new Request(
      "https://state/tasks/" + created.task.id + "/claim", { method: "POST" }
    ));
    assert.equal(claim.status, 409, mutation);
    const stored = (await storage.get("tasks"))[0];
    assert.equal(stored.status, "awaiting_approval", mutation);
    assert.equal(stored.approvedAt, null, mutation);
    assert.equal(stored.approvedPayloadDigest, undefined, mutation);
    assert.equal(stored.leaseToken, undefined, mutation);
    assert.equal(stored.leaseExpiresAt, undefined, mutation);
    assert.match(stored.lastError, /Review and approve it again/, mutation);
    assert.equal(await storage.getAlarm(), null, mutation);

    const audit = await (await state.fetch(new Request("https://state/audit"))).json();
    assert.ok(audit.events.some(event =>
      event.entityId === created.task.id &&
      event.event === "approval_invalidated" &&
      event.status === "awaiting_approval" &&
      event.terminal === true
    ), mutation);

    const reapproved = await state.fetch(new Request(
      "https://state/tasks/" + created.task.id + "/approve", { method: "POST" }
    ));
    assert.equal(reapproved.status, 200, mutation);
    const afterApproval = (await storage.get("tasks"))[0];
    assert.equal(afterApproval.status, "approved_waiting_for_executor", mutation);
    assert.equal(afterApproval.automaticRetries, 0, mutation);
    assert.equal(afterApproval.lastError, undefined, mutation);
  }
});

test("manual retry restarts the bounded retry budget after a terminal failure", async () => {
  const storage = new MemoryStorage();
  const state = new FreedomState({ storage }, {});
  const createdResponse = await state.fetch(new Request("https://state/tasks", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Manual retry after failure" })
  }));
  const created = await createdResponse.json();
  await state.fetch(new Request("https://state/tasks/" + created.task.id + "/approve", { method: "POST" }));
  for (let index = 0; index < 3; index++) {
    const claimResponse = await state.fetch(new Request("https://state/tasks/" + created.task.id + "/claim", { method: "POST" }));
    const claim = await claimResponse.json();
    const failResponse = await state.fetch(new Request("https://state/tasks/" + created.task.id + "/fail", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaseToken: claim.leaseToken, error: "Deterministic failure." })
    }));
    assert.equal(failResponse.status, 200);
    if (index < 2) {
      const tasks = await storage.get("tasks");
      tasks[0].retryAt = new Date(Date.now() - 1000).toISOString();
      await storage.put("tasks", tasks);
    }
  }
  let task = (await storage.get("tasks"))[0];
  assert.equal(task.status, "failed");
  assert.equal(task.attempts, 3);
  const retryResponse = await state.fetch(new Request("https://state/tasks/" + created.task.id + "/retry", { method: "POST" }));
  assert.equal(retryResponse.status, 200);
  task = (await storage.get("tasks"))[0];
  assert.equal(task.status, "approved_waiting_for_executor");
  assert.equal(task.automaticRetries, 0);
  assert.equal(task.attempts, 3);
  assert.equal(task.lastError, undefined);
  assert.equal(task.retryAt, undefined);
});

test("cancelling a running task invalidates its lease and prevents stale completion", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Cancel active execution" } });
  await call(env, `/tasks/${created.data.task.id}/approve`, { method: "POST" });
  const claimed = await call(env, `/tasks/${created.data.task.id}/claim`, { method: "POST" });
  const cancelled = await call(env, `/tasks/${created.data.task.id}/cancel`, { method: "POST" });
  assert.equal(cancelled.response.status, 200);
  assert.equal(cancelled.data.task.status, "cancelled");
  const stale = await call(env, `/tasks/${created.data.task.id}/complete`, {
    method: "POST", body: { leaseToken: claimed.data.leaseToken, output: "Must not be stored." }
  });
  assert.equal(stale.response.status, 409);
});


test("the alarm reclaims an expired task lease and invalidates the stale worker token", async () => {
  const storage = new MemoryStorage();
  const state = new FreedomState({ storage }, {});
  const createdResponse = await state.fetch(new Request("https://state/tasks", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Recover an abandoned lease" })
  }));
  const created = await createdResponse.json();
  await state.fetch(new Request("https://state/tasks/" + created.task.id + "/approve", { method: "POST" }));
  const firstClaimResponse = await state.fetch(new Request("https://state/tasks/" + created.task.id + "/claim", { method: "POST" }));
  const firstClaim = await firstClaimResponse.json();

  const tasks = await storage.get("tasks");
  tasks[0].leaseExpiresAt = new Date(Date.now() - 1000).toISOString();
  await storage.put("tasks", tasks);
  await state.alarm();

  const recovered = (await storage.get("tasks"))[0];
  assert.equal(recovered.status, "approved_waiting_for_executor");
  assert.equal(recovered.attempts, 2);
  assert.equal(recovered.automaticRetries, 2);
  assert.ok(recovered.retryAt);
  const staleCompletion = await state.fetch(new Request("https://state/tasks/" + created.task.id + "/complete", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ leaseToken: firstClaim.leaseToken, output: "Stale output." })
  }));
  assert.equal(staleCompletion.status, 409);
});


test("Firebase-authenticated PWA requests are isolated by verified user identity", async () => {
  const originalFetch = globalThis.fetch;
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "firebase-isolation-key", use: "sig", alg: "RS256", key_ops: ["verify"] });
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("securetoken@system.gserviceaccount.com")) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" }
      });
    }
    return originalFetch(input, init);
  };

  try {
    const env = environment();
    delete env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE;
    delete env.FREEDOM_API_TOKEN;
    env.FIREBASE_PROJECT_ID = "freedom-firebase-12345";
    env.FIREBASE_ALLOWED_EMAILS = "alice@example.test,bob@example.test";
    env.FREEDOM_STATE = new MemoryNamespace();
    const now = Math.floor(Date.now() / 1000);
    const makeFirebaseToken = (userId, email) => createAccessToken(keys.privateKey, {
      iss: "https://securetoken.google.com/" + env.FIREBASE_PROJECT_ID,
      aud: env.FIREBASE_PROJECT_ID,
      sub: userId,
      user_id: userId,
      iat: now - 10,
      exp: now + 3500,
      auth_time: now - 20,
      email,
      email_verified: true,
      firebase: { sign_in_provider: "password" }
    }, "firebase-isolation-key");

    const aliceToken = await makeFirebaseToken("firebase-alice", "alice@example.test");
    const bobToken = await makeFirebaseToken("firebase-bob", "bob@example.test");
    const deniedToken = await makeFirebaseToken("firebase-charlie", "charlie@example.test");

    const unauthenticated = await call(env, "/tasks", { origin: env.FREEDOM_APP_ORIGIN });
    assert.equal(unauthenticated.response.status, 401);

    const badOrigin = await call(env, "/tasks", {
      token: aliceToken, origin: "https://attacker.example"
    });
    assert.equal(badOrigin.response.status, 403);

    const deniedEmail = await call(env, "/tasks", {
      token: deniedToken, origin: env.FREEDOM_APP_ORIGIN
    });
    assert.equal(deniedEmail.response.status, 403);

    const aliceCreated = await call(env, "/tasks", {
      method: "POST", token: aliceToken, origin: env.FREEDOM_APP_ORIGIN,
      body: { title: "Alice private task" }
    });
    const bobCreated = await call(env, "/tasks", {
      method: "POST", token: bobToken, origin: env.FREEDOM_APP_ORIGIN,
      body: { title: "Bob private task" }
    });
    assert.equal(aliceCreated.response.status, 201);
    assert.equal(bobCreated.response.status, 201);
    const aliceTaskId = aliceCreated.data.task.id;
    const bobTaskId = bobCreated.data.task.id;

    const aliceTasks = await call(env, "/tasks", { token: aliceToken, origin: env.FREEDOM_APP_ORIGIN });
    const bobTasks = await call(env, "/tasks", { token: bobToken, origin: env.FREEDOM_APP_ORIGIN });
    assert.deepEqual(aliceTasks.data.tasks.map(task => task.id), [aliceTaskId]);
    assert.deepEqual(bobTasks.data.tasks.map(task => task.id), [bobTaskId]);

    const crossUserApproval = await call(env, "/tasks/" + aliceTaskId + "/approve", {
      method: "POST", token: bobToken, origin: env.FREEDOM_APP_ORIGIN
    });
    assert.equal(crossUserApproval.response.status, 404);

    const ownApproval = await call(env, "/tasks/" + aliceTaskId + "/approve", {
      method: "POST", token: aliceToken, origin: env.FREEDOM_APP_ORIGIN
    });
    assert.equal(ownApproval.response.status, 200);
    const bobTasksAfter = await call(env, "/tasks", { token: bobToken, origin: env.FREEDOM_APP_ORIGIN });
    assert.deepEqual(bobTasksAfter.data.tasks.map(task => task.id), [bobTaskId]);

    const aliceHistorySaved = await call(env, "/agent/history", {
      method: "POST", token: aliceToken, origin: env.FREEDOM_APP_ORIGIN,
      body: {
        conversationId: "alice-private-thread",
        messages: [{ role: "user", content: "Alice private conversation history." }]
      }
    });
    assert.equal(aliceHistorySaved.response.status, 200);
    const aliceHistory = await call(env, "/agent/history?conversationId=alice-private-thread", {
      token: aliceToken, origin: env.FREEDOM_APP_ORIGIN
    });
    const bobHistory = await call(env, "/agent/history?conversationId=alice-private-thread", {
      token: bobToken, origin: env.FREEDOM_APP_ORIGIN
    });
    assert.equal(aliceHistory.data.messages[0].content, "Alice private conversation history.");
    assert.deepEqual(bobHistory.data.messages, []);

    const aliceConversations = await call(env, "/agent/conversations", {
      token: aliceToken, origin: env.FREEDOM_APP_ORIGIN
    });
    const bobConversations = await call(env, "/agent/conversations", {
      token: bobToken, origin: env.FREEDOM_APP_ORIGIN
    });
    assert.deepEqual(aliceConversations.data.conversations.map(item => item.id), ["alice-private-thread"]);
    assert.deepEqual(bobConversations.data.conversations, []);

    const crossUserDelete = await call(env, "/agent/conversations/alice-private-thread", {
      method: "DELETE", token: bobToken, origin: env.FREEDOM_APP_ORIGIN
    });
    assert.equal(crossUserDelete.response.status, 404);
    const aliceHistoryAfterDelete = await call(env, "/agent/history?conversationId=alice-private-thread", {
      token: aliceToken, origin: env.FREEDOM_APP_ORIGIN
    });
    assert.equal(aliceHistoryAfterDelete.data.messages[0].content, "Alice private conversation history.");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
