import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../sw.js", import.meta.url), "utf8");
const CACHE_NAME = source.match(/const CACHE=["\']([^"\']+)["\']/)?.[1];
const APP_VERSION = source.match(/["']\.\/app\.js\?v=(\d+)["']/)?.[1];

function response(body, ok = true) {
  return { body, ok, clone() { return response(body, ok); } };
}

function createHarness({ fetchImpl = async () => response("network"), putImpl, initialCacheNames = [], scope = "https://freedom.test/" } = {}) {
  const handlers = new Map();
  const cacheStore = new Map();
  const deleted = [];
  let skippedWaiting = false;
  let claimed = false;

  for (const name of initialCacheNames) {
    cacheStore.set(name, {
      entries: new Map(),
      async addAll() {},
      async put(request, value) { this.entries.set(request.url, value); },
      async match(request) { return this.entries.get(request.url) || null; }
    });
  }

  const caches = {
    async open(name) {
      if (!cacheStore.has(name)) {
        cacheStore.set(name, {
          entries: new Map(),
          async addAll(files) { this.precachedFiles = [...files]; },
          async put(request, value) {
            if (putImpl) await putImpl(request, value);
            this.entries.set(request.url, value);
          },
          async match(request) { return this.entries.get(request.url) || null; }
        });
      }
      return cacheStore.get(name);
    },
    async keys() { return [...cacheStore.keys()]; },
    async delete(name) { deleted.push(name); return cacheStore.delete(name); },
    async match(request) {
      for (const cache of cacheStore.values()) {
        const value = await cache.match(request);
        if (value) return value;
      }
      return null;
    }
  };

  const self = {
    location: { origin: "https://freedom.test", href: "https://freedom.test/" },
    registration: { scope },
    clients: { async claim() { claimed = true; } },
    addEventListener(name, handler) { handlers.set(name, handler); },
    async skipWaiting() { skippedWaiting = true; }
  };

  vm.runInNewContext(source, { self, caches, fetch: fetchImpl, URL, Promise });
  return {
    handlers, cacheStore, deleted,
    get skippedWaiting() { return skippedWaiting; },
    get claimed() { return claimed; }
  };
}

function triggerFetch(harness, request) {
  let promise;
  harness.handlers.get("fetch")({
    request,
    respondWith(value) { promise = value; }
  });
  return promise;
}

test("install precaches the current shell and activates only after all assets are cached", async () => {
  const harness = createHarness();
  let install;
  harness.handlers.get("install")({ waitUntil(value) { install = value; } });
  await install;
  assert.equal(harness.skippedWaiting, true);
  const cache = harness.cacheStore.get(CACHE_NAME);
  assert.ok(cache.precachedFiles.includes("./core/session-epoch.js"));
  assert.ok(cache.precachedFiles.includes("./firebase-config.js"));
  assert.ok(cache.precachedFiles.includes("./core/verified-module.js"));
  assert.ok(cache.precachedFiles.includes("./vendor/webllm-runtime.json"));
  assert.ok(!cache.precachedFiles.includes("./vendor/webllm-runtime.js"), "large runtime bundle is cached lazily on first model load");
  assert.ok(cache.precachedFiles.includes("./app.js?v=" + APP_VERSION));
  for (const file of cache.precachedFiles) {
    if (file === "./") continue;
    const relative = file.replace(/^\.\//, "").split("?")[0];
    await readFile(new URL("../" + relative, import.meta.url));
  }
  assert.ok(cache.precachedFiles.includes("./core/model-lifecycle.js"));
});

test("activation removes only obsolete Project Freedom shell caches", async () => {
  const harness = createHarness({ initialCacheNames: [
    "project-freedom-shell-v93", CACHE_NAME, "another-application-cache"
  ] });
  let activation;
  harness.handlers.get("activate")({ waitUntil(value) { activation = value; } });
  await activation;
  assert.deepEqual(harness.deleted, ["project-freedom-shell-v93"]);
  assert.equal(harness.claimed, true);
});

test("online fetch waits for the cache write before completing", async () => {
  let releaseWrite;
  const writeGate = new Promise(resolve => { releaseWrite = resolve; });
  const harness = createHarness({ fetchImpl: async () => network, putImpl: () => writeGate });
  const network = response("fresh");
  const result = triggerFetch(harness, { method: "GET", url: "https://freedom.test/app.js" });
  let settled = false;
  result.then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  releaseWrite();
  assert.strictEqual(await result, network);
  assert.equal(settled, true);
});

test("cache quota/write failures do not break a successful network response", async () => {
  const network = response("fresh");
  const harness = createHarness({
    fetchImpl: async () => network,
    putImpl: async () => { throw new Error("QuotaExceededError"); }
  });
  assert.strictEqual(
    await triggerFetch(harness, { method: "GET", url: "https://freedom.test/styles.css" }),
    network
  );
});

test("offline fetch falls back to a cached response", async () => {
  const installed = createHarness({ fetchImpl: async () => { throw new Error("offline"); } });
  let install;
  installed.handlers.get("install")({ waitUntil(value) { install = value; } });
  await install;
  const cached = response("cached shell");
  installed.cacheStore.get(CACHE_NAME).entries.set("https://freedom.test/index.html", cached);
  const result = await triggerFetch(installed, { method: "GET", url: "https://freedom.test/index.html" });
  assert.strictEqual(result, cached);
});

test("non-GET and cross-origin requests are left to the browser", () => {
  const harness = createHarness();
  let intercepted = false;
  const event = { request: { method: "POST", url: "https://freedom.test/api" }, respondWith() { intercepted = true; } };
  harness.handlers.get("fetch")(event);
  assert.equal(intercepted, false);
  harness.handlers.get("fetch")({
    request: { method: "GET", url: "https://api.example.test/data" },
    respondWith() { intercepted = true; }
  });
  assert.equal(intercepted, false);
});

test("same-origin navigations outside the registered app scope are not intercepted", async () => {
  const harness = createHarness({ scope: "https://freedom.test/project-freedom/" });
  let intercepted = false;
  harness.handlers.get("fetch")({
    request: {
      method: "GET",
      mode: "navigate",
      url: "https://freedom.test/another-app/"
    },
    respondWith() { intercepted = true; }
  });
  assert.equal(intercepted, false);

  const inScope = triggerFetch(harness, {
    method: "GET",
    mode: "navigate",
    url: "https://freedom.test/project-freedom/chat"
  });
  assert.ok(inScope, "app deep links should retain the offline shell fallback");
  await inScope;
});

test("vendored WebLLM runtime is cached on first load and served cache-first thereafter", async () => {
  let networkCalls = 0;
  const network = response("verified runtime bytes");
  const harness = createHarness({
    initialCacheNames: [CACHE_NAME],
    fetchImpl: async () => { networkCalls++; return network; }
  });
  const request = { method: "GET", url: "https://freedom.test/vendor/webllm-runtime.js" };
  assert.strictEqual(await triggerFetch(harness, request), network);
  const cached = harness.cacheStore.get(CACHE_NAME).entries.get(request.url);
  assert.ok(cached);
  assert.strictEqual(await triggerFetch(harness, request), cached);
  assert.equal(networkCalls, 1);
});
