import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../sw.js", import.meta.url), "utf8");

function response(label, { cacheControl = "", vary = "", ok = true, type = "basic" } = {}) {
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

function harness(fetchImpl) {
  const listeners = new Map();
  const entries = new Map();
  const base = new URL("https://freedom.example/app/");
  const cache = {
    async addAll(files) {
      for (const file of files) entries.set(new URL(file, base).href, response("precache:" + file));
    },
    async put(request, value) { entries.set(request.url, value); },
    async match(request, options = {}) {
      const key = typeof request === "string" ? new URL(request, base).href : request.url;
      if (entries.has(key)) return entries.get(key);
      if (options.ignoreSearch) {
        const target = new URL(key);
        for (const [saved, value] of entries) {
          const candidate = new URL(saved);
          if (candidate.origin === target.origin && candidate.pathname === target.pathname) return value;
        }
      }
      return undefined;
    }
  };
  const caches = {
    async open() { return cache; },
    async keys() { return ["project-freedom-shell-v94", "project-freedom-shell-v95"]; },
    async delete() { return true; },
    async match(request, options) { return cache.match(request, options); }
  };
  const self = {
    location: base,
    registration: { scope: "https://freedom.example/app/" },
    registration: { scope: base.href },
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
    async dispatch(request) {
      let result = null;
      const pending = [];
      listeners.get("fetch")({
        request,
        respondWith(promise) { result = promise; },
        waitUntil(promise) { pending.push(promise); }
      });
      if (!result) return { intercepted: false };
      const value = await result;
      await Promise.all(pending);
      return { intercepted: true, value };
    }
  };
}

test("service worker only intercepts same-origin shell assets and app navigations", async () => {
  const app = harness(async () => response("network"));
  assert.equal((await app.dispatch({ url: "https://freedom.example/app/api/private", method: "GET", mode: "cors" })).intercepted, false);
  assert.equal((await app.dispatch({ url: "https://cdn.example/app.js", method: "GET", mode: "cors" })).intercepted, false);
  assert.equal((await app.dispatch({ url: "https://freedom.example/app/styles.css", method: "GET", mode: "cors" })).intercepted, true);
});

test("private and no-store shell responses are not written to the offline cache", async () => {
  const app = harness(async () => response("private", { cacheControl: "private, no-store" }));
  const request = { url: "https://freedom.example/app/index.html", method: "GET", mode: "cors" };
  const result = await app.dispatch(request);
  assert.equal(result.value.label, "private");
  assert.equal(app.entries.has(request.url), false);
});

test("Vary star responses are not cached", async () => {
  const app = harness(async () => response("vary", { vary: "*" }));
  const request = { url: "https://freedom.example/app/styles.css", method: "GET", mode: "cors" };
  await app.dispatch(request);
  assert.equal(app.entries.has(request.url), false);
});

test("offline navigation falls back to the cached app shell", async () => {
  const app = harness(async () => { throw new Error("offline"); });
  await app.install();
  const result = await app.dispatch({ url: "https://freedom.example/app/deep/link", method: "GET", mode: "navigate" });
  assert.equal(result.intercepted, true);
  assert.equal(result.value.label, "precache:./index.html");
});

test("non-GET requests are never intercepted", async () => {
  const app = harness(async () => response("network"));
  const result = await app.dispatch({ url: "https://freedom.example/app/index.html", method: "POST", mode: "cors" });
  assert.equal(result.intercepted, false);
});
