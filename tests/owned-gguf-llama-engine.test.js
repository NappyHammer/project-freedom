import test from "node:test";
import assert from "node:assert/strict";
import { createOwnedGGUFLlamaEngine } from "../core/owned-gguf-llama-engine.js";
import { buildTinyLlamaGGUF } from "./fixtures/tiny-llama-gguf.js";

const digest = "c".repeat(64);

function setup(overrides = {}) {
  const { omitOutputWeight = false, ...manifestOverrides } = overrides;
  const architecture = manifestOverrides.architecture ?? "llama";
  const fixtureArchitecture = architecture === "mistral" ? "mistral" : "llama";
  const bytes = buildTinyLlamaGGUF({
    architecture: fixtureArchitecture,
    slidingWindow: fixtureArchitecture === "mistral" ? 64 : null,
    omitOutputWeight
  });
  const manifest = {
    modelId: `tiny-${architecture}`,
    architecture,
    tokenizerId: "llama-sentencepiece",
    licenseId: "test-fixture-only",
    weightsSha256: digest,
    contextLength: 128,
    vocabSize: 4,
    stopTokenIds: [2],
    ...manifestOverrides
  };
  const engine = createOwnedGGUFLlamaEngine({
    readModel: async () => bytes,
    hashBytes: async () => digest,
    manifest,
    maxModelBytes: 1024 * 1024,
    maxDecodedElements: 1024,
    maxGenerationTokens: 8
  });
  return { engine, bytes, manifest };
}

test("loads a local GGUF and generates a response using only first-party components", async () => {
  const { engine } = setup();
  const loaded = await engine.load();
  assert.equal(loaded.loaded, true);
  assert.equal(engine.loaded, true);
  assert.equal(engine.backendInfo.architecture, "llama");
  const result = await engine.generate("hi", {
    maxTokens: 1,
    temperature: 0,
    repetitionPenalty: 1
  });
  assert.deepEqual(result.tokenIds, [3]);
  assert.equal(result.text, "hi");
  assert.equal(result.finishReason, "length");
  await engine.unload();
  assert.equal(engine.loaded, false);
  assert.equal(engine.backendInfo, null);
});

test("loads a tied-embedding GGUF when output.weight is omitted", async () => {
  const { engine } = setup({ omitOutputWeight: true });
  const loaded = await engine.load();
  assert.equal(loaded.loaded, true);
  const result = await engine.generate("hi", {
    maxTokens: 1,
    temperature: 0,
    repetitionPenalty: 1
  });
  assert.deepEqual(result.tokenIds, [3]);
  assert.equal(result.text, "hi");
  await engine.unload();
});

test("loads a first-party Mistral GGUF and applies its sliding-window configuration", async () => {
  const { engine } = setup({ architecture: "mistral" });
  const loaded = await engine.load();
  assert.equal(loaded.loaded, true);
  assert.equal(engine.backendInfo.architecture, "mistral");
  assert.equal(engine.model.architecture, "mistral");
  const result = await engine.generate("hi", {
    maxTokens: 1, temperature: 0, repetitionPenalty: 1
  });
  assert.deepEqual(result.tokenIds, [3]);
  await engine.unload();
});

test("rejects a model whose bytes do not match the manifest fingerprint", async () => {
  const { engine } = setup({ weightsSha256: "d".repeat(64) });
  await assert.rejects(() => engine.load(), /SHA-256/);
  assert.equal(engine.loaded, false);
});

test("rejects a decoded model that exceeds the configured memory budget", async () => {
  const constrained = createOwnedGGUFLlamaEngine({
    readModel: async () => buildTinyLlamaGGUF(),
    hashBytes: async () => digest,
    manifest: {
      modelId: "tiny-llama", architecture: "llama",
      tokenizerId: "llama-sentencepiece", licenseId: "test-fixture-only",
      weightsSha256: digest, contextLength: 128, vocabSize: 4
    },
    maxModelBytes: 1024 * 1024,
    maxDecodedElements: 8
  });
  await assert.rejects(() => constrained.load(), /memory budget/);
  assert.equal(constrained.loaded, false);
});

test("requires local byte and hash adapters and rejects unsupported manifest architecture", async () => {
  assert.throws(() => createOwnedGGUFLlamaEngine({
    readModel: async () => new Uint8Array(1),
    manifest: {}
  }), /local model reader, SHA-256 adapter/);
  const { engine } = setup({ architecture: "other" });
  await assert.rejects(() => engine.load(), /fingerprinted Llama model manifest/);
});

test("accepts a stable vault identifier independent of the GGUF display name", async () => {
  const { engine } = setup({ modelId: "d34db33f-0000-4000-8000-000000000001" });
  const loaded = await engine.load();
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.modelId, "d34db33f-0000-4000-8000-000000000001");
  assert.equal(engine.backendInfo.name, "tiny-llama");
  await engine.unload();
});

