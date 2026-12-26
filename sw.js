const CACHE="project-freedom-shell-v103";
const FILES=[
  "./", "./index.html", "./styles.css?v=103", "./app.js?v=103", "./unified-intent.js",
  "./file-attachments.js", "./pocketpal-provider.js", "./firebase-config.js", "./core/model-runtime.js", "./core/model-lifecycle.js",
  "./core/capability-registry.js", "./core/task-orchestrator.js", "./core/memory-store.js",
  "./core/browser-capabilities.js", "./core/session-epoch.js", "./core/verified-module.js", "./core/legacy-memory.js", "./core/serial-queue.js", "./manifest.webmanifest", "./vendor/webllm-runtime.json", "./vendor/WEBLLM-LICENSE.txt",
  "./icon.svg", "./apple-touch-icon.png", "./icon-192.png", "./model-worker.js"
];
const RUNTIME_FILES=["./vendor/webllm-runtime.js"];
const RUNTIME_PATHS=new Set(RUNTIME_FILES.map(file=>new URL(file,self.location.href).pathname));
const SHELL_PATHS=new Set([...FILES,...RUNTIME_FILES].map(file=>new URL(file,self.location.href).pathname));
const APP_SCOPE_PATH=new URL(self.registration.scope).pathname;

self.addEventListener("install", event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(FILES);
  await self.skipWaiting();
})()));

self.addEventListener("activate", event => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys
    .filter(key => key.startsWith("project-freedom-shell-") && key !== CACHE)
    .map(key => caches.delete(key)));
  await self.clients.claim();
})()));

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  const isShellAsset = SHELL_PATHS.has(url.pathname);
  const isInAppScope = url.pathname.startsWith(APP_SCOPE_PATH);
  if (request.method !== "GET" || url.origin !== self.location.origin || !isInAppScope ||
      (!isShellAsset && request.mode !== "navigate")) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (RUNTIME_PATHS.has(url.pathname)) {
      const verifiedRuntime = await cache.match(request, { ignoreSearch: true });
      if (verifiedRuntime) return verifiedRuntime;
    }
    try {
      const response = await fetch(request);
      const cacheControl = response.headers?.get("Cache-Control") || "";
      const vary = response.headers?.get("Vary") || "";
      const cacheable = isShellAsset && response.ok && response.type !== "opaque" &&
        !/\b(?:private|no-store)\b/i.test(cacheControl) && vary.trim() !== "*";
      if (cacheable) {
        // Keep the fetch alive until the write completes, but quota errors
        // must never turn a successful online response into a failure.
        await cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === "navigate") {
        const shell = await cache.match("./index.html");
        if (shell) return shell;
      }
      throw error;
    }
  })());
});
