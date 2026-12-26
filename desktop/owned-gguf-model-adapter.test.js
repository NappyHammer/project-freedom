import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModelRuntimeRegistry } from "../core/model-runtime.js";
import { createNodeOwnedGGUFModelAdapter } from "./owned-gguf-model-adapter.js";
import { buildTinyLlamaGGUF } from "../tests/fixtures/tiny-llama-gguf.js";

test("registers a first-party local GGUF engine and generates in strict independence mode", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-owned-gguf-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const modelPath = path.join(root, "tiny-llama.gguf");
  await fs.writeFile(modelPath, buildTinyLlamaGGUF());
  const adapter = await createNodeOwnedGGUFModelAdapter({
    modelPath, licenseId: "test-fixture-only",
    maxModelBytes: 1024 * 1024, maxDecodedElements: 1024,
    maxGenerationTokens: 8, defaultOutputTokens: 1
  });
  const registry = new ModelRuntimeRegistry().register(adapter);
  const readiness = await registry.resolve({ task: "text.generate", independenceMode: true });
  assert.equal(readiness.available, true);
  assert.equal(readiness.execution, "local");
  assert.equal(readiness.adapter.owner, "project-freedom");
  const result = await registry.generate({ task: "text.generate", prompt: "hi" }, {
    independenceMode: true, maxOutputTokens: 1, temperature: 0, repetitionPenalty: 1
  });
  assert.equal(result.text, "hi");
  assert.equal(result.execution, "local");
  assert.equal(result.adapterId, "freedom.owned-gguf-llama");
  assert.equal(result.model, "tiny-llama");
  const disposal = await registry.disposeAll();
  assert.equal(disposal.disposed, 1);
  assert.deepEqual(disposal.failures, []);
  assert.equal((await adapter.checkAvailability()).available, false);
});

test("loads a local Mistral GGUF through the desktop adapter", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-owned-mistral-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const modelPath = path.join(root, "tiny-mistral.gguf");
  await fs.writeFile(modelPath, buildTinyLlamaGGUF({ architecture: "mistral", slidingWindow: 64 }));
  const adapter = await createNodeOwnedGGUFModelAdapter({
    modelPath, licenseId: "test-fixture-only",
    maxModelBytes: 1024 * 1024, maxDecodedElements: 1024,
    maxGenerationTokens: 8, defaultOutputTokens: 1
  });
  const result = await adapter.generate({ task: "text.generate", prompt: "hi" }, {
    maxOutputTokens: 1, temperature: 0, repetitionPenalty: 1
  });
  assert.equal(result.text, "hi");
  assert.equal(result.model, "tiny-mistral");
  await adapter.dispose();
});

test("requires a license record and rejects non-GGUF files", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "freedom-owned-gguf-invalid-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const textPath = path.join(root, "not-a-model.txt");
  await fs.writeFile(textPath, "not a GGUF file");
  await assert.rejects(
    () => createNodeOwnedGGUFModelAdapter({ modelPath: textPath, licenseId: "MIT" }),
    /\.gguf file extension/
  );
  const modelPath = path.join(root, "bad.gguf");
  await fs.writeFile(modelPath, "not a GGUF file");
  await assert.rejects(
    () => createNodeOwnedGGUFModelAdapter({ modelPath, licenseId: "" }),
    /license identifier/
  );
  await assert.rejects(
    () => createNodeOwnedGGUFModelAdapter({ modelPath, licenseId: "MIT" }),
    /GGUF/
  );
});
