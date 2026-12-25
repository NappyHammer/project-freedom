const CACHE = "project-freedom-shell-v94";
const FILES = [
  "./", "./index.html", "./styles.css", "./app.js?v=94", "./unified-intent.js",
  "./file-attachments.js", "./pocketpal-provider.js", "./core/model-runtime.js",
  "./core/capability-registry.js", "./core/task-orchestrator.js", "./core/memory-store.js",
  "./core/browser-capabilities.js", "./core/session-epoch.js", "./manifest.webmanifest",
  "./icon.svg", "./apple-touch-icon.png", "./icon-192.png", "./model-worker.js"
];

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
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok) {
        // Cache writes are awaited, but storage/quota failures must not break a
        // successful online response. Offline fallback remains best-effort.
        try {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
        } catch {}
      }
      return response;
    } catch (error) {
      const cached = await caches.match(request);
      if (cached) return cached;
      throw error;
    }
  })());
});
