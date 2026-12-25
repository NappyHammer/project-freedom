import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../sw.js", import.meta.url), "utf8");

function makeResponse(label, { cacheControl = "", ok = true, type = "basic", vary = "" } = {}) {
  return {
    label, ok, type,
    headers: { get(name) {
      if (name.toLowerCase() === "cache-control") return cacheControl;
      if (name.toLowerCase() === "vary") return vary;
      return null;
    } },
    clone() { return this; }
  };
}

function createWorkerHarness(fetchImpl) {
  const listeners = new Map();
  const entries = new Map();
  const location = new URL("https://freedom.example/app/");
  const cache = {
    async addAll(files) {
      for (const file of files) entries.set(new URL(file, location).href, makeResponse("precache:" + file));
    },
    async put(request, response) { entries.set(request.url, response); },
    async match(request, options = {}) {
      const key = typeof request === "string" ? new URL(request, location).href : request.url;
      if (entries.has(key)) return entries.get(key);
      if (options.ignoreSearch) {
        const target = new URL(key);
        for (const [saved, response] of entries) {
          const candidate = new URL(saved);
          if (candidate.origin === target.origin && candidate.pathname === target.pathname) return response;
        }
      }
      return undefined;
    }
  };
  const caches = {
    async open() { return cache; },
    async keys() { return ["project-freedom-shell-v94", "project-freedom-shell-v95"]; },
    async delete(key) { return key === "project-freedom-shell-v94"; },
    async match(request, options) { return cache.match(request, options); }
  };
  const self = {
    location,
    clients: { async claim() {} },
    async skipWaiting() {},
    addEventListener(name, callback) { listeners.set(name, callback); }
  };
  vm.runInNewContext(source, { self, caches, fetch: fetchImpl, URL, Promise });
  return {
    entries,
    async install() {
      const pending = [];
      listeners.get("install")({ waitUntil(promise) { pending.push(promise); } });
      await Promise.all(pending);
    },
    async dispatchFetch(request) {
      const pending = [];
      let responsePromise = null;
      const event = {
        request,
        respondWith(promise) { responsePromise = promise; },
        waitUntil(promise) { pending.push(promise); }
      };
      listeners.get("fetch")(event);
      if (!responsePromise) return { intercepted: false };
      const response = await responsePromise;
      await Promise.all(pending);
      return { intercepted: true, response };
    },
    listeners
  };
}

test("service worker only intercepts same-origin shell assets and app navigations", async () => {
  const harness = createWorkerHarness(async () => makeResponse("network"));
  const api = await harness.dispatchFetch({
    url: "https://freedom.example/app/api/private", method: "GET", mode: "cors"
  });
  assert.equal(api.intercepted, false);
  const external = await harness.dispatchFetch({
    url: "https://cdn.example/app.js", method: "GET", mode: "cors"
  });
  assert.equal(external.intercepted, false);
  const shell = await harness.dispatchFetch({
    url: "https://freedom.example/app/styles.css", method: "GET", mode: "cors"
  });
  assert.equal(shell.intercepted, true);
});

test("private and no-store shell responses are never written to the offline cache", async () => {
  const harness = createWorkerHarness(async () => makeResponse("private", { cacheControl: "private, no-store" }));
  const request = { url: "https://freedom.example/app/index.html", method: "GET", mode: "cors" };
  const result = await harness.dispatchFetch(request);
  assert.equal(result.response.label, "private");
  assert.notEqual((await harness.entries.get(request.url))?.label, "private");
});

test("offline navigation falls back to the cached app shell", async () => {
  const harness = createWorkerHarness(async () => { throw new Error("offline"); });
  await harness.install();
  const result = await harness.dispatchFetch({
    url: "https://freedom.example/app/a/deep/link", method: "GET", mode: "navigate"
  });
  assert.equal(result.intercepted, true);
  assert.equal(result.response.label, "precache:./index.html");
});

test("non-GET requests are never intercepted", async () => {
  const harness = createWorkerHarness(async () => makeResponse("network"));
  const result = await harness.dispatchFetch({
    url: "https://freedom.example/app/index.html", method: "POST", mode: "cors"
  });
  assert.equal(result.intercepted, false);
});
