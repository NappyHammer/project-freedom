import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { X509Certificate } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPairingManager } from "./pairing-manager.js";
import { ensureDesktopCertificate } from "./certificate-manager.js";
import { createDesktopRuntime, createOpenAICompatibleLocalAdapter } from "./runtime.js";


function requestPinnedTestHttps(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, { method, headers, rejectUnauthorized: false }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        text: Buffer.concat(chunks).toString("utf8")
      }));
    });
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

function fakeModels() {
  const calls = [];
  return {
    calls,
    list: () => [{ id: "test.local", execution: "local", tasks: ["text.generate"] }],
    async generate(request, options) {
      calls.push({ request, options });
      return { text: "local reply", model: "test-model", execution: "local", adapterId: "test.local" };
    }
  };
}

async function withRuntime(options, run) {
  const models = options.modelRuntime || fakeModels();
  const runtime = createDesktopRuntime({ modelRuntime: models, ...options });
  const address = await runtime.start();
  try {
    await run({ runtime, models, base: `http://127.0.0.1:${address.port}` });
  } finally {
    await runtime.close();
  }
}

test("desktop runtime binds to loopback, exposes minimal health, and authenticates model routes", async () => {
  await withRuntime({}, async ({ runtime, base }) => {
    const health = await fetch(base + "/health");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, runtime: "project-freedom-desktop" });

    assert.equal((await fetch(base + "/v1/models")).status, 401);
    assert.equal((await fetch(base + "/v1/models", {
      headers: { authorization: "Bearer wrong-token" }
    })).status, 401);

    const models = await fetch(base + "/v1/models", {
      headers: { authorization: `Bearer ${runtime.token}` }
    });
    assert.equal(models.status, 200);
    assert.equal((await models.json()).models[0].id, "test.local");
  });
});

test("chat uses the configured local model runtime and never opts into hosted inference", async () => {
  await withRuntime({}, async ({ runtime, models, base }) => {
    const response = await fetch(base + "/v1/chat", {
      method: "POST",
      headers: {
        authorization: `Bearer ${runtime.token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ prompt: "hello" })
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).text, "local reply");
    assert.equal(models.calls.length, 1);
    assert.equal(models.calls[0].request.task, "text.generate");
    assert.equal(models.calls[0].options.allowHosted, false);
    assert.deepEqual(models.calls[0].options.preferredExecution, ["local", "user-hosted"]);
  });
});

test("chat rejects malformed and unexpected payload fields", async () => {
  await withRuntime({}, async ({ runtime, base }) => {
    const headers = {
      authorization: `Bearer ${runtime.token}`,
      "content-type": "application/json"
    };
    const malformed = await fetch(base + "/v1/chat", {
      method: "POST", headers, body: "{"
    });
    assert.equal(malformed.status, 400);
    const extra = await fetch(base + "/v1/chat", {
      method: "POST", headers, body: JSON.stringify({ prompt: "hello", allowHosted: true })
    });
    assert.equal(extra.status, 400);
  });
});

test("desktop runtime accepts exact same-origin dashboard requests without opening cross-origin access", async () => {
  await withRuntime({}, async ({ runtime, base }) => {
    const origin = base;
    const sameOrigin = await fetch(base + "/v1/models", {
      headers: { origin, authorization: `Bearer ${runtime.token}` }
    });
    assert.equal(sameOrigin.status, 200);

    const denied = await fetch(base + "/v1/models", {
      headers: { origin: "https://untrusted.example", authorization: `Bearer ${runtime.token}` }
    });
    assert.equal(denied.status, 403);
  });
});

test("desktop runtime enforces CORS allowlist", async () => {
  await withRuntime({ allowedOrigins: ["https://freedom.example"] }, async ({ runtime, base }) => {
    const denied = await fetch(base + "/v1/models", {
      headers: { origin: "https://untrusted.example", authorization: `Bearer ${runtime.token}` }
    });
    assert.equal(denied.status, 403);
    const allowed = await fetch(base + "/v1/models", {
      headers: { origin: "https://freedom.example", authorization: `Bearer ${runtime.token}` }
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://freedom.example");
  });
});

test("non-loopback binding requires explicit remote mode and a strong caller token", () => {
  const modelRuntime = fakeModels();
  assert.throws(() => createDesktopRuntime({ modelRuntime, host: "0.0.0.0" }), /HTTPS key\/cert/);
  assert.throws(() => createDesktopRuntime({
    modelRuntime, host: "0.0.0.0", allowRemote: true, token: "too-short", tlsOptions: { key: "key", cert: "cert" }
  }), /32 characters/);
  assert.throws(() => createDesktopRuntime({
    modelRuntime, host: "0.0.0.0", allowRemote: true, token: "x".repeat(40)
  }), /HTTPS key\/cert/);
});

test("local OpenAI-compatible adapter rejects non-loopback endpoints", () => {
  assert.throws(() => createOpenAICompatibleLocalAdapter({
    endpoint: "https://example.com/v1", model: "local-model"
  }), /loopback/);
  assert.throws(() => createOpenAICompatibleLocalAdapter({
    endpoint: "http://127.0.0.1:11434/v1?token=secret", model: "local-model"
  }), /loopback/);
});

test("local OpenAI-compatible adapter speaks the local chat-completions contract", async () => {
  const server = createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: "tiny-local" }] }));
      return;
    }
    if (request.url === "/v1/chat/completions") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const parsed = JSON.parse(body);
      assert.equal(parsed.model, "tiny-local");
      assert.equal(parsed.messages[0].content, "hello");
      assert.equal(parsed.max_tokens, 128);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        model: "tiny-local",
        choices: [{ message: { content: "hello from local inference" } }]
      }));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const adapter = createOpenAICompatibleLocalAdapter({
      endpoint: `http://127.0.0.1:${port}/v1`,
      model: "tiny-local"
    });
    assert.equal((await adapter.checkAvailability()).available, true);
    await assert.rejects(
      adapter.generate({ prompt: "hello" }, { maxOutputTokens: 8193 }),
      /output token limit/
    );
    const result = await adapter.generate({ prompt: "hello" }, { maxOutputTokens: 128 });
    assert.equal(result.text, "hello from local inference");
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test("paired device tokens are restricted to their granted route scopes", async () => {
  const requestedScopes = [];
  const pairingManager = {
    authenticate(token, scope) {
      requestedScopes.push({ token, scope });
      if (token !== "device-token-with-enough-entropy-123456789") return null;
      return ["models.list", "chat.use"].includes(scope) ? { id: "device-1", scopes: ["models.list", "chat.use"] } : null;
    }
  };
  await withRuntime({
    pairingManager,
    capabilityRegistry: {
      list: () => [],
      async check() { return { available: true }; }
    },
    taskOrchestrator: { async run() { return { status: "completed" }; } }
  }, async ({ base }) => {
    const headers = { authorization: "Bearer device-token-with-enough-entropy-123456789" };
    assert.equal((await fetch(base + "/v1/models", { headers })).status, 200);
    assert.equal((await fetch(base + "/v1/chat", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hello" })
    })).status, 200);
    assert.equal((await fetch(base + "/v1/capabilities", { headers })).status, 401);
    assert.equal((await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ plan: [{ id: "step-1", capabilityId: "x", task: "x" }] })
    })).status, 401);
  });
  assert.deepEqual(requestedScopes.map(item => item.scope), [
    "models.list", "chat.use", "capabilities.list", "capabilities.run"
  ]);
});


test("pairing endpoints refuse plaintext transport and expose no identity on HTTP", async () => {
  const pairingManager = {
    createSession() { throw new Error("must not create on HTTP"); },
    requestPairing() { throw new Error("must not accept on HTTP"); },
    listPendingRequests() { return []; },
    approveRequest() { throw new Error("must not approve on HTTP"); },
    authenticate() { return null; }
  };
  await withRuntime({ pairingManager }, async ({ runtime, base }) => {
    assert.equal(runtime.tlsEnabled, false);
    assert.equal(runtime.certificateFingerprint, null);
    const identity = await fetch(base + "/v1/security/identity");
    assert.equal(identity.status, 404);
    const session = await fetch(base + "/v1/pairing/session", {
      method: "POST",
      headers: { authorization: "Bearer " + runtime.token }
    });
    assert.equal(session.status, 403);
    const request = await fetch(base + "/v1/pairing/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "x", code: "y", deviceName: "iPhone" })
    });
    assert.equal(request.status, 403);
  });
});

test("HTTPS desktop dashboard creates sessions and manages paired-device revocation", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "freedom-dashboard-"));
  const certificate = await ensureDesktopCertificate({ directory });
  assert.equal(new X509Certificate(certificate.cert).ca, true);
  const pairingManager = createPairingManager();
  const ownerToken = "owner-token-with-more-than-thirty-two-characters";
  const runtime = createDesktopRuntime({
    modelRuntime: fakeModels(),
    pairingManager,
    host: "127.0.0.1",
    port: 0,
    token: ownerToken,
    tlsOptions: { key: certificate.key, cert: certificate.cert }
  });
  const address = await runtime.start();
  const base = "https://127.0.0.1:" + address.port;
  try {
    assert.equal(runtime.tlsEnabled, true);
    const dashboard = await requestPinnedTestHttps(base + "/");
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.text, /Desktop control center/);
    assert.match(dashboard.headers["content-security-policy"], /frame-ancestors 'none'/);
    const config = await requestPinnedTestHttps(base + "/dashboard-config.js");
    assert.ok(config.text.includes(certificate.fingerprint));
    const certificateDownload = await requestPinnedTestHttps(base + "/desktop-certificate.cer");
    assert.equal(certificateDownload.status, 200);
    assert.equal(certificateDownload.headers["content-type"], "application/pkix-cert");
    const trustProfile = await requestPinnedTestHttps(base + "/desktop-trust.mobileconfig");
    assert.equal(trustProfile.status, 200);
    assert.ok(trustProfile.text.includes("com.apple.security.root"));
    assert.ok(trustProfile.text.includes(new X509Certificate(certificate.cert).raw.toString("base64")));
    const profileUuids = [...trustProfile.text.matchAll(/<key>PayloadUUID<\/key><string>([^<]+)<\/string>/g)].map(match => match[1]);
    assert.equal(profileUuids.length, 2);
    assert.equal(new Set(profileUuids).size, 2);
    assert.equal((await requestPinnedTestHttps(base + "/v1/pairing/devices")).status, 401);

    const sessionResponse = await requestPinnedTestHttps(base + "/v1/pairing/session", {
      method: "POST",
      headers: { authorization: "Bearer " + ownerToken, "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(sessionResponse.status, 201);
    const session = JSON.parse(sessionResponse.text);
    assert.ok(session.code);
    const deliverySecret = "x".repeat(43);
    const submitted = await requestPinnedTestHttps(base + "/v1/pairing/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: session.sessionId, code: session.code,
        deviceName: "Test iPhone", deliverySecret
      })
    });
    assert.equal(submitted.status, 202);
    const pairingRequest = JSON.parse(submitted.text);
    const headers = { authorization: "Bearer " + ownerToken };
    const pendingList = await requestPinnedTestHttps(base + "/v1/pairing/requests", { headers });
    assert.equal(JSON.parse(pendingList.text).requests[0].id, pairingRequest.requestId);
    const decision = await requestPinnedTestHttps(base + "/v1/pairing/requests/" + pairingRequest.requestId + "/decision", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ approved: true, scopes: ["chat.use"] })
    });
    assert.equal(decision.status, 200);
    assert.equal(Object.hasOwn(JSON.parse(decision.text), "token"), false);
    const claim = await requestPinnedTestHttps(base + "/v1/pairing/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: pairingRequest.requestId, deliverySecret })
    });
    assert.equal(claim.status, 200);
    const approved = JSON.parse(claim.text);
    assert.equal(approved.status, "approved");
    assert.equal(approved.token.length >= 32, true);
    const devices = await requestPinnedTestHttps(base + "/v1/pairing/devices", { headers });
    assert.equal(devices.status, 200);
    const device = JSON.parse(devices.text).devices[0];
    assert.equal(device.name, "Test iPhone");
    assert.equal(Object.hasOwn(device, "token"), false);
    const revoked = await requestPinnedTestHttps(base + "/v1/pairing/devices/" + encodeURIComponent(device.id) + "/revoke", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}"
    });
    assert.equal(revoked.status, 200);
    assert.equal(pairingManager.authenticate(approved.token, "chat.use"), null);
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("paired devices cannot inherit owner-only runtime permissions", async () => {
  const deviceScopes = ["capabilities.list", "capabilities.run"];
  const pairingManager = {
    authenticate(token, requiredScope) {
      if (token !== "device-token-with-sufficient-entropy" || !deviceScopes.includes(requiredScope)) return null;
      return { id: "limited-device", scopes: deviceScopes };
    }
  };
  const capabilityRegistry = {
    list: () => [{ id: "memory.notes.write", permissions: ["memory.notes.write"] }],
    async check({ context }) {
      return {
        available: context.grantedPermissions.includes("memory.notes.write"),
        missingPermissions: context.grantedPermissions.includes("memory.notes.write") ? [] : ["memory.notes.write"]
      };
    }
  };
  let taskContext;
  const taskOrchestrator = {
    async run({ context }) { taskContext = context; return { status: "completed" }; }
  };
  await withRuntime({
    pairingManager,
    grantedPermissions: ["memory.notes.write"],
    capabilityRegistry,
    taskOrchestrator
  }, async ({ base }) => {
    const headers = { authorization: "Bearer device-token-with-sufficient-entropy" };
    const capabilities = await fetch(base + "/v1/capabilities", { headers });
    assert.equal(capabilities.status, 200);
    assert.equal((await capabilities.json()).capabilities[0].available, false);
    const task = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ plan: [{ id: "write", capabilityId: "memory.notes.write", task: "memory.write" }] })
    });
    assert.equal(task.status, 200);
    assert.deepEqual(taskContext.grantedPermissions, deviceScopes);
  });
});

test("paired-device capability scopes flow into readiness and task permission checks", async () => {
  const scopes = ["capabilities.list", "capabilities.run", "memory.notes.read"];
  const observed = [];
  const pairingManager = {
    authenticate(token, requiredScope) {
      if (token !== "scoped-device-token-with-sufficient-entropy" || !scopes.includes(requiredScope)) return null;
      return { id: "scoped-device", name: "Read-only phone", scopes };
    }
  };
  const capabilityRegistry = {
    list: () => [{ id: "memory.notes.read", permissions: ["memory.notes.read"] }],
    async check({ context }) {
      observed.push([...context.grantedPermissions]);
      return { available: context.grantedPermissions.includes("memory.notes.read") };
    }
  };
  let taskContext;
  const taskOrchestrator = {
    async run({ context }) { taskContext = context; return { status: "completed" }; }
  };
  await withRuntime({ pairingManager, capabilityRegistry, taskOrchestrator }, async ({ base }) => {
    const headers = { authorization: "Bearer scoped-device-token-with-sufficient-entropy" };
    const capabilities = await fetch(base + "/v1/capabilities", { headers });
    assert.equal(capabilities.status, 200);
    assert.equal((await capabilities.json()).capabilities[0].available, true);
    const task = await fetch(base + "/v1/tasks", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ plan: [{ id: "read", capabilityId: "memory.notes.read", task: "memory.read" }] })
    });
    assert.equal(task.status, 200);
  });
  assert.ok(observed[0].includes("memory.notes.read"));
  assert.ok(!observed[0].includes("memory.notes.write"));
  assert.ok(taskContext.grantedPermissions.includes("memory.notes.read"));
  assert.ok(!taskContext.grantedPermissions.includes("memory.notes.write"));
});


test("client disconnect cancels in-flight local model generation", async () => {
  let modelSignal;
  let observedAbort = false;
  const modelRuntime = {
    list: () => [],
    async generate(_request, options) {
      modelSignal = options.signal;
      return new Promise((resolve, reject) => {
        const cancel = () => {
          observedAbort = true;
          const error = new Error("cancelled");
          error.name = "AbortError";
          reject(error);
        };
        if (modelSignal.aborted) cancel();
        else modelSignal.addEventListener("abort", cancel, { once: true });
      });
    }
  };
  await withRuntime({ modelRuntime }, async ({ runtime, base }) => {
    const clientRequest = httpRequest(base + "/v1/chat", {
      method: "POST",
      headers: {
        authorization: `Bearer ${runtime.token}`,
        "content-type": "application/json"
      }
    });
    const responsePromise = new Promise((resolve, reject) => {
      clientRequest.once("response", resolve);
      clientRequest.once("error", reject);
    });
    clientRequest.end(JSON.stringify({ prompt: "a request that will be cancelled" }));
    const deadline = Date.now() + 3000;
    while (!modelSignal && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(modelSignal, "model runtime did not receive the request");
    clientRequest.destroy();
    await assert.rejects(responsePromise);
    const abortDeadline = Date.now() + 3000;
    while (!observedAbort && Date.now() < abortDeadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(observedAbort, true);
  });
});

test("client disconnect cancels an in-flight orchestrated task", async () => {
  let taskSignal;
  let observedAbort = false;
  const capabilityRegistry = { list: () => [], async check() { return { available: true }; } };
  const taskOrchestrator = {
    async run({ signal }) {
      taskSignal = signal;
      return new Promise((resolve, reject) => {
        const cancel = () => {
          observedAbort = true;
          const error = new Error("cancelled");
          error.name = "AbortError";
          reject(error);
        };
        if (signal.aborted) cancel();
        else signal.addEventListener("abort", cancel, { once: true });
      });
    }
  };
  await withRuntime({ capabilityRegistry, taskOrchestrator }, async ({ runtime, base }) => {
    const clientRequest = httpRequest(base + "/v1/tasks", {
      method: "POST",
      headers: {
        authorization: `Bearer ${runtime.token}`,
        "content-type": "application/json"
      }
    });
    const responsePromise = new Promise((resolve, reject) => {
      clientRequest.once("response", resolve);
      clientRequest.once("error", reject);
    });
    clientRequest.end(JSON.stringify({ plan: [{
      id: "cancel", capabilityId: "test.long-running", task: "test.run"
    }] }));
    const deadline = Date.now() + 3000;
    while (!taskSignal && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(taskSignal, "task orchestrator did not receive the request");
    clientRequest.destroy();
    await assert.rejects(responsePromise);
    const abortDeadline = Date.now() + 3000;
    while (!observedAbort && Date.now() < abortDeadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(observedAbort, true);
  });
});


test("strict independence mode lists and invokes only Freedom-owned local model adapters", async () => {
  const modelRuntime = {
    calls: [],
    list: () => [
      { id: "freedom.local", execution: "local", owner: "project-freedom", tasks: ["text.generate"] },
      { id: "optional.loopback", execution: "user-hosted", owner: "third-party", tasks: ["text.generate"] }
    ],
    async generate(request, options) {
      this.calls.push({ request, options });
      return { text: "Freedom local response", model: "freedom.local", execution: "local", adapterId: "freedom.local" };
    }
  };
  await withRuntime({ modelRuntime, independenceMode: true }, async ({ runtime, base }) => {
    const modelsResponse = await fetch(base + "/v1/models", {
      headers: { authorization: `Bearer ${runtime.token}` }
    });
    assert.equal(modelsResponse.status, 200);
    assert.deepEqual((await modelsResponse.json()).models.map(model => model.id), ["freedom.local"]);
    const chatResponse = await fetch(base + "/v1/chat", {
      method: "POST",
      headers: {
        authorization: `Bearer ${runtime.token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ prompt: "work offline" })
    });
    assert.equal(chatResponse.status, 200);
    assert.equal((await chatResponse.json()).text, "Freedom local response");
    assert.equal(modelRuntime.calls[0].options.independenceMode, true);
    assert.equal(modelRuntime.calls[0].options.allowHosted, false);
  });
});
