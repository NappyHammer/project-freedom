import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile(new URL("../webllm-bundle-manifest.json", import.meta.url), "utf8"));
const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
const worker = await readFile(new URL("../model-worker.js", import.meta.url), "utf8");

test("WebLLM runtime is built from the exact reviewed upstream commit", () => {
  assert.equal(manifest.version, "0.2.89");
  assert.equal(manifest.sourceCommit, "df83db6cb05bd78daf0cb1afd8c5da550c4a7c6e");
  assert.equal(manifest.license, "Apache-2.0");
});

test("same-origin WebLLM bundles match their generated SHA-256 manifest", async () => {
  for (const file of ["webllm.bundle.js", "model-worker.bundle.js"]) {
    const bytes = await readFile(new URL("../" + file, import.meta.url));
    const digest = createHash("sha256").update(bytes).digest("hex");
    assert.equal(manifest.files[file]?.sha256, digest, `${file} integrity mismatch`);
  }
});

test("application and worker do not import the WebLLM runtime from a CDN", () => {
  assert.match(app, /import\(["']\.\/webllm\.bundle\.js["']\)/);
  assert.match(worker, /from ["']@mlc-ai\/web-llm["']/);
  assert.ok(app.includes('new Worker("./model-worker.bundle.js"'));
  assert.doesNotMatch(app + worker, /https:\/\/(?:esm\.run|cdn\.jsdelivr\.net)\/@mlc-ai\/web-llm/);
});
