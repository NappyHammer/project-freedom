import test from "node:test";
import assert from "node:assert/strict";
import worker, { FreedomState } from "./worker.js";

class MemoryStorage {
  constructor() { this.values = new Map(); }
  async get(key) { return this.values.get(key); }
  async put(key, value) { this.values.set(key, structuredClone(value)); }
}

class MemoryNamespace {
  constructor() {
    this.instance = new FreedomState({ storage: new MemoryStorage() }, {});
  }
  idFromName(name) { return name; }
  get() { return { fetch: request => this.instance.fetch(request) }; }
}

function environment(token = "test-secret") {
  return {
    FREEDOM_API_TOKEN: token,
    FREEDOM_STATE: new MemoryNamespace()
  };
}

async function call(env, path, { method = "GET", body, rawBody, token = env.FREEDOM_API_TOKEN } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined || rawBody !== undefined) headers["content-type"] = "application/json";
  const response = await worker.fetch(new Request(`https://freedom.test${path}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body)
  }), env);
  return { response, data: await response.json() };
}

test("health is public and reports that no executor is configured", async () => {
  const { response, data } = await call(environment(), "/health", { token: null });
  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.executorConfigured, false);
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

test("cancellation closes an open task", async () => {
  const env = environment();
  const created = await call(env, "/tasks", { method: "POST", body: { title: "Cancel me" } });
  const cancelled = await call(env, `/tasks/${created.data.task.id}/cancel`, { method: "POST" });
  assert.equal(cancelled.response.status, 200);
  assert.equal(cancelled.data.task.status, "cancelled");
});

test("task creation rejects malformed JSON and non-object JSON bodies", async () => {
  const env = environment();
  const malformed = await call(env, "/tasks", { method: "POST", rawBody: '{"title":' });
  assert.equal(malformed.response.status, 400);
  assert.match(malformed.data.error, /valid JSON/);

  const array = await call(env, "/tasks", { method: "POST", rawBody: '[]' });
  assert.equal(array.response.status, 400);
  assert.match(array.data.error, /JSON object/);
});

test("task creation rejects request bodies larger than 16 KiB", async () => {
  const env = environment();
  const oversized = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Oversized", details: "x".repeat(17 * 1024) }
  });
  assert.equal(oversized.response.status, 413);
  assert.match(oversized.data.error, /too large/);
});

test("task details remain bounded to 5000 characters", async () => {
  const env = environment();
  const created = await call(env, "/tasks", {
    method: "POST",
    body: { title: "Bounded details", details: "x".repeat(6000) }
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.task.details.length, 5000);
});
