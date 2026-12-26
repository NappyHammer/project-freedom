import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { loadVerifiedWebLLM, verifyRuntimeBytes } from "../core/verified-module.js";

const [PINNED_BYTES, PINNED_MANIFEST] = await Promise.all([
  readFile(new URL("../vendor/webllm-runtime.js", import.meta.url)),
  readFile(new URL("../vendor/webllm-runtime.json", import.meta.url), "utf8").then(JSON.parse)
]);

test("verified runtime loader accepts only the exact pinned release bytes", async () => {
  assert.equal(
    await verifyRuntimeBytes(PINNED_BYTES, PINNED_MANIFEST, webcrypto),
    PINNED_MANIFEST.sha256
  );
});

test("verified runtime loader rejects altered bytes and a self-rewritten manifest digest", async () => {
  const alteredBytes = Buffer.from(PINNED_BYTES);
  alteredBytes[0] ^= 0xff;
  await assert.rejects(
    verifyRuntimeBytes(alteredBytes, PINNED_MANIFEST, webcrypto),
    /integrity verification failed/
  );
  await assert.rejects(
    verifyRuntimeBytes(alteredBytes, {
      ...PINNED_MANIFEST,
      sha256: "0".repeat(64)
    }, webcrypto),
    /pinned upstream release/
  );
  await assert.rejects(
    verifyRuntimeBytes(PINNED_BYTES, {
      ...PINNED_MANIFEST,
      upstreamCommit: "untrusted"
    }, webcrypto),
    /pinned upstream release/
  );
});

test("runtime module is imported only after its local bundle passes the compiled-in digest", async () => {
  const imported = [];
  const fetchImpl = async url => url.pathname.endsWith(".json")
    ? new Response(JSON.stringify(PINNED_MANIFEST), { status: 200 })
    : new Response(PINNED_BYTES, { status: 200 });
  const loaded = await loadVerifiedWebLLM({
    fetchImpl,
    cryptoProvider: webcrypto,
    importer: async url => { imported.push(url); return { url }; }
  });
  assert.equal(imported.length, 1);
  assert.match(imported[0], /^blob:/);
  assert.equal(loaded.url, imported[0]);
});

test("runtime loader refuses to import a tampered bundle even when its manifest is unchanged", async () => {
  const alteredBytes = Buffer.from(PINNED_BYTES);
  alteredBytes[0] ^= 0xff;
  const imported = [];
  const fetchImpl = async url => url.pathname.endsWith(".json")
    ? new Response(JSON.stringify(PINNED_MANIFEST), { status: 200 })
    : new Response(alteredBytes, { status: 200 });
  await assert.rejects(loadVerifiedWebLLM({
    fetchImpl,
    cryptoProvider: webcrypto,
    importer: async url => { imported.push(url); return {}; }
  }), /integrity verification failed/);
  assert.equal(imported.length, 0);
});

test("vendored WebLLM runtime is a single self-contained module", async () => {
  const runtime = PINNED_BYTES.toString("utf8");
  assert.doesNotMatch(runtime, /\bimport\s*\(/);
  assert.doesNotMatch(runtime, /(?:^|\n)\s*import\s+/);
});

test("app and model worker no longer import WebLLM executable code from a CDN", async () => {
  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  const worker = await readFile(new URL("../model-worker.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /https:\/\/esm\.run\/@mlc-ai\/web-llm/);
  assert.doesNotMatch(worker, /https:\/\/esm\.run\/@mlc-ai\/web-llm/);
  assert.match(app, /loadVerifiedWebLLM/);
  assert.match(worker, /loadVerifiedWebLLM/);
});
