import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { loadVerifiedWebLLM, verifyRuntimeBytes } from "../core/verified-module.js";

const UPSTREAM_COMMIT = "df83db6cb05bd78daf0cb1afd8c5da550c4a7c6e";

function manifestFor(bytes) {
  return {
    package: "@mlc-ai/web-llm",
    version: "0.2.89",
    upstreamCommit: UPSTREAM_COMMIT,
    file: "webllm-runtime.js",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength
  };
}

test("verified runtime loader accepts the pinned release and matching SHA-256", async () => {
  const bytes = Buffer.from("export const runtimeMarker = true;");
  const manifest = manifestFor(bytes);
  assert.equal(await verifyRuntimeBytes(bytes, manifest, webcrypto), manifest.sha256);
});

test("verified runtime loader rejects altered bytes and altered release metadata", async () => {
  const bytes = Buffer.from("export const runtimeMarker = true;");
  const manifest = manifestFor(bytes);
  await assert.rejects(
    verifyRuntimeBytes(Buffer.from("export const runtimeMarker = false;"), manifest, webcrypto),
    /integrity verification failed/
  );
  await assert.rejects(
    verifyRuntimeBytes(bytes, { ...manifest, upstreamCommit: "untrusted" }, webcrypto),
    /pinned upstream release/
  );
  await assert.rejects(
    verifyRuntimeBytes(bytes, { ...manifest, bytes: manifest.bytes + 1 }, webcrypto),
    /pinned upstream release/
  );
});

test("runtime module is imported only after its local bundle passes integrity verification", async () => {
  const bytes = Buffer.from("export const runtimeMarker = true;");
  const manifest = manifestFor(bytes);
  const imported = [];
  const fetchImpl = async url => url.pathname.endsWith(".json")
    ? new Response(JSON.stringify(manifest), { status: 200 })
    : new Response(bytes, { status: 200 });
  const loaded = await loadVerifiedWebLLM({
    fetchImpl,
    cryptoProvider: webcrypto,
    importer: async url => { imported.push(url); return { url }; }
  });
  assert.equal(imported.length, 1);
  assert.match(imported[0], /vendor\/webllm-runtime\.js$/);
  assert.equal(loaded.url, imported[0]);
});

test("runtime loader refuses to import a tampered bundle", async () => {
  const bytes = Buffer.from("trusted bytes");
  const manifest = manifestFor(bytes);
  const imported = [];
  const fetchImpl = async url => url.pathname.endsWith(".json")
    ? new Response(JSON.stringify(manifest), { status: 200 })
    : new Response("tampered bytes", { status: 200 });
  await assert.rejects(loadVerifiedWebLLM({
    fetchImpl,
    cryptoProvider: webcrypto,
    importer: async url => { imported.push(url); return {}; }
  }), /integrity verification failed/);
  assert.equal(imported.length, 0);
});

test("vendored WebLLM runtime is a single self-contained module", async () => {
  const runtime = await readFile(new URL("../vendor/webllm-runtime.js", import.meta.url), "utf8");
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
