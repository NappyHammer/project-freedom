const WEBLLM_RELEASE = Object.freeze({
  package: "@mlc-ai/web-llm",
  version: "0.2.89",
  upstreamCommit: "df83db6cb05bd78daf0cb1afd8c5da550c4a7c6e",
  // This digest is compiled into the trusted loader, not accepted from the
  // adjacent manifest as its own trust anchor.
  sha256: "af270d7e38c242e27107748a29151d14ea336d0068805d7ebe2d6d01d25c9134",
  bytes: 6822275
});

const MANIFEST_URL = new URL("../vendor/webllm-runtime.json", import.meta.url);
const RUNTIME_URL = new URL("../vendor/webllm-runtime.js", import.meta.url);

function toHex(bytes) {
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyRuntimeBytes(bytes, manifest, cryptoProvider = globalThis.crypto) {
  if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) {
    throw new TypeError("WebLLM runtime bytes must be an ArrayBuffer or typed array.");
  }
  if (!manifest || manifest.package !== WEBLLM_RELEASE.package ||
      manifest.version !== WEBLLM_RELEASE.version ||
      manifest.upstreamCommit !== WEBLLM_RELEASE.upstreamCommit ||
      manifest.file !== "webllm-runtime.js" ||
      manifest.sha256 !== WEBLLM_RELEASE.sha256 ||
      manifest.bytes !== WEBLLM_RELEASE.bytes ||
      bytes.byteLength !== WEBLLM_RELEASE.bytes) {
    throw new Error("WebLLM runtime manifest does not match the pinned upstream release.");
  }

  const digest = await cryptoProvider.subtle.digest("SHA-256", bytes);
  const actual = toHex(digest);
  if (actual !== manifest.sha256) {
    throw new Error("WebLLM runtime integrity verification failed; refusing to execute unverified code.");
  }
  return actual;
}

async function evictCachedRuntime() {
  if (!globalThis.caches?.keys) return;
  const keys = await globalThis.caches.keys();
  await Promise.all(keys
    .filter(key => key.startsWith("project-freedom-shell-"))
    .map(async key => {
      const cache = await globalThis.caches.open(key);
      await cache.delete(RUNTIME_URL);
    }));
}

export async function loadVerifiedWebLLM({
  fetchImpl = globalThis.fetch,
  cryptoProvider = globalThis.crypto,
  importer = url => import(url)
} = {}) {
  const manifestResponse = await fetchImpl(MANIFEST_URL, { cache: "no-cache" });
  if (!manifestResponse.ok) throw new Error("The local WebLLM runtime manifest could not be loaded.");
  const manifest = await manifestResponse.json();
  if (manifest.file !== RUNTIME_URL.pathname.split("/").pop()) {
    throw new Error("The local WebLLM runtime manifest points to an unexpected file.");
  }

  const runtimeResponse = await fetchImpl(RUNTIME_URL, { cache: "no-cache" });
  if (!runtimeResponse.ok) throw new Error("The local WebLLM runtime bundle could not be loaded.");
  const bytes = await runtimeResponse.arrayBuffer();
  try {
    await verifyRuntimeBytes(bytes, manifest, cryptoProvider);
  } catch (error) {
    await evictCachedRuntime();
    throw error;
  }

  // Import the exact bytes that passed verification. The service worker
  // separately caches the same-origin source URL for subsequent offline loads.
  if (typeof URL?.createObjectURL !== "function" || typeof Blob !== "function") {
    throw new Error("This browser cannot safely import the verified local WebLLM runtime.");
  }
  const moduleURL = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
  try {
    return await importer(moduleURL);
  } finally {
    URL.revokeObjectURL(moduleURL);
  }
}
