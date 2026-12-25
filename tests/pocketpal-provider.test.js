import test from "node:test";
import assert from "node:assert/strict";
import { normalizePocketPalBaseUrl, fetchPocketPalModels, createPocketPalChatCompletion } from "../pocketpal-provider.js";

test("accepts same-device loopback HTTP and secure HTTPS PocketPal endpoints", () => {
  assert.equal(normalizePocketPalBaseUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080");
  assert.equal(normalizePocketPalBaseUrl("https://pocketpal.example/api"), "https://pocketpal.example/api");
});

test("rejects insecure non-loopback hosts and URLs containing credentials or query data", () => {
  assert.throws(() => normalizePocketPalBaseUrl("http://192.168.1.10:8080"), /HTTPS/);
  assert.throws(() => normalizePocketPalBaseUrl("http://user:pass@127.0.0.1:8080"), /credentials/);
  assert.throws(() => normalizePocketPalBaseUrl("http://127.0.0.1:8080?token=x"), /credentials/);
});

test("discovers the loaded model and sends an authenticated non-streaming completion", async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/v1/models")) return new Response(JSON.stringify({ data: [{ id: "loaded-model" }] }), { status: 200 });
    return new Response(JSON.stringify({ model: "loaded-model", choices: [{ message: { content: "Hello from PocketPal" } }] }), { status: 200 });
  };
  const models = await fetchPocketPalModels("http://127.0.0.1:8080", "secret", fakeFetch);
  assert.equal(models.models[0].id, "loaded-model");
  const result = await createPocketPalChatCompletion("http://127.0.0.1:8080", "secret", [{ role: "user", content: "Hi" }], {}, fakeFetch);
  assert.equal(result.content, "Hello from PocketPal");
  const completion = calls.find(call => call.url.endsWith("/v1/chat/completions"));
  assert.equal(completion.options.headers.Authorization, "Bearer secret");
  assert.equal(JSON.parse(completion.options.body).stream, false);
  assert.equal(completion.options.credentials, "omit");
  assert.ok(completion.options.signal instanceof AbortSignal, "requests should be cancellable on timeout");
});

test("sends bounded data-URI images as OpenAI-compatible local vision content", async () => {
  let completionBody;
  const fakeFetch = async (url, options) => {
    if (url.endsWith("/v1/models")) return new Response(JSON.stringify({ data: [{ id: "local-vision-model" }] }), { status: 200 });
    completionBody = JSON.parse(options.body);
    return new Response(JSON.stringify({ model: "local-vision-model", choices: [{ message: { content: "A red bicycle." } }] }), { status: 200 });
  };
  const result = await createPocketPalChatCompletion("http://127.0.0.1:8080", "", [{
    role: "user",
    content: [
      { type: "text", text: "Describe this photo." },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,ZmFrZQ==" } }
    ]
  }], {}, fakeFetch);
  assert.equal(result.content, "A red bicycle.");
  assert.equal(completionBody.messages[0].content[1].image_url.url, "data:image/jpeg;base64,ZmFrZQ==");
});

test("rejects remote image URLs, excessive image counts, and oversized local image data", async () => {
  const fetchNever = async () => { throw new Error("invalid request must not reach PocketPal"); };
  await assert.rejects(createPocketPalChatCompletion("http://127.0.0.1:8080", "", [{
    role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/photo.jpg" } }]
  }], {}, fetchNever), /attachment limits/);
  await assert.rejects(createPocketPalChatCompletion("http://127.0.0.1:8080", "", [{
    role: "user", content: Array.from({ length: 5 }, () => ({
      type: "image_url", image_url: { url: "data:image/jpeg;base64,ZmFrZQ==" }
    }))
  }], {}, fetchNever), /attachment limits/);
  await assert.rejects(createPocketPalChatCompletion("http://127.0.0.1:8080", "", [{
    role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64," + "A".repeat(2_100_001) } }]
  }], {}, fetchNever), /attachment limits/);
});

test("explains PocketPal browser permission and authentication failures", async () => {
  await assert.rejects(fetchPocketPalModels("http://127.0.0.1:8080", "", async () =>
    new Response(JSON.stringify({ error: "web_apps_off" }), { status: 403 })), /Allow web apps/);
  await assert.rejects(fetchPocketPalModels("http://127.0.0.1:8080", "bad", async () =>
    new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })), /API key/);
});



test("aborts stalled PocketPal requests with a clear timeout message", async () => {
  await assert.rejects(fetchPocketPalModels("http://127.0.0.1:8080", "", async (_url, options) =>
    new Promise((_resolve, reject) => options.signal.addEventListener("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true })
    ), 5), /took too long to respond/);
});


test("keeps the timeout active while PocketPal response JSON is being read", async () => {
  await assert.rejects(fetchPocketPalModels("http://127.0.0.1:8080", "", async (_url, options) => ({
    ok: true,
    json: () => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true }))
  }), 5), /took too long to respond/);
});


test("propagates caller cancellation through model discovery and completion", async () => {
  const controller = new AbortController();
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, signal: options.signal });
    if (url.endsWith("/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "loaded-model" }] }), { status: 200 });
    }
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () =>
        reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    });
  };
  const pending = createPocketPalChatCompletion(
    "http://127.0.0.1:8080", "", [{ role: "user", content: "Hi" }],
    { signal: controller.signal }, fakeFetch, 1000
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  controller.abort();
  await assert.rejects(pending, error => error.name === "AbortError");
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.signal instanceof AbortSignal));
});
