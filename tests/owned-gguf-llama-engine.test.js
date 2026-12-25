import test from "node:test";
import assert from "node:assert/strict";
import { createOwnedGGUFLlamaEngine } from "../core/owned-gguf-llama-engine.js";

const digest = "c".repeat(64);

function buildTinyLlamaGGUF() {
  const bytes = [];
  const pushBytes = values => { for (const value of values) bytes.push(value); };
  const u8 = value => { bytes.push(value & 0xff); };
  const u32 = value => {
    const buffer = new ArrayBuffer(4);
    new DataView(buffer).setUint32(0, value, true);
    pushBytes(new Uint8Array(buffer));
  };
  const u64 = value => {
    const buffer = new ArrayBuffer(8);
    new DataView(buffer).setBigUint64(0, BigInt(value), true);
    pushBytes(new Uint8Array(buffer));
  };
  const f32 = value => {
    const buffer = new ArrayBuffer(4);
    new DataView(buffer).setFloat32(0, value, true);
    pushBytes(new Uint8Array(buffer));
  };
  const string = value => {
    const encoded = new TextEncoder().encode(value);
    u64(encoded.length);
    pushBytes(encoded);
  };
  const metadataString = (key, value) => { string(key); u32(8); string(value); };
  const metadataU32 = (key, value) => { string(key); u32(4); u32(value); };
  const metadataBool = (key, value) => { string(key); u32(7); u8(value ? 1 : 0); };
  const metadataArray = (key, type, values, write) => {
    string(key); u32(9); u32(type); u64(values.length);
    for (const value of values) write(value);
  };

  const weights = [];
  const add = (name, shape, values = null) => {
    const count = shape.reduce((a, b) => a * b, 1);
    const data = values ?? new Array(count).fill(0);
    weights.push({ name, shape, data, byteLength: count * 4 });
  };
  add("token_embd.weight", [4, 4], [
    0,0,0,0, 0,0,0,0, 0,0,0,0, 1,1,1,1
  ]);
  add("output_norm.weight", [4], [1,1,1,1]);
  add("output.weight", [4, 4], [
    0,0,0,0, 0,0,0,0, 0,0,0,0, 1,1,1,1
  ]);
  add("blk.0.attn_norm.weight", [4], [1,1,1,1]);
  add("blk.0.attn_q.weight", [4,4]);
  add("blk.0.attn_k.weight", [2,4]);
  add("blk.0.attn_v.weight", [2,4]);
  add("blk.0.attn_output.weight", [4,4]);
  add("blk.0.ffn_norm.weight", [4], [1,1,1,1]);
  add("blk.0.ffn_gate.weight", [4,4]);
  add("blk.0.ffn_up.weight", [4,4]);
  add("blk.0.ffn_down.weight", [4,4]);

  const offsets = [];
  let cursor = 0;
  for (const weight of weights) {
    cursor = Math.ceil(cursor / 32) * 32;
    offsets.push(cursor);
    cursor += weight.byteLength;
  }
  const totalDataBytes = Math.ceil(cursor / 32) * 32;

  u32(0x46554747); u32(3); u64(weights.length); u64(19);
  metadataString("general.architecture", "llama");
  metadataU32("general.alignment", 32);
  metadataString("general.name", "tiny-llama");
  metadataString("tokenizer.ggml.model", "llama");
  metadataArray("tokenizer.ggml.tokens", 8,
    ["<unk>", "<s>", "</s>", "▁hi"], string);
  metadataArray("tokenizer.ggml.scores", 6, [0,0,0,2], f32);
  metadataArray("tokenizer.ggml.token_type", 5, [2,3,3,1], u32);
  metadataU32("tokenizer.ggml.unknown_token_id", 0);
  metadataU32("tokenizer.ggml.bos_token_id", 1);
  metadataU32("tokenizer.ggml.eos_token_id", 2);
  metadataBool("tokenizer.ggml.add_bos_token", true);
  metadataBool("tokenizer.ggml.add_eos_token", false);
  metadataU32("llama.block_count", 1);
  metadataU32("llama.context_length", 128);
  metadataU32("llama.embedding_length", 4);
  metadataU32("llama.feed_forward_length", 4);
  metadataU32("llama.attention.head_count", 2);
  metadataU32("llama.attention.head_count_kv", 1);
  string("llama.rope.freq_base"); u32(6); f32(10000);

  for (let i = 0; i < weights.length; i += 1) {
    const weight = weights[i];
    string(weight.name);
    u32(weight.shape.length);
    for (const dimension of [...weight.shape].reverse()) u64(dimension);
    u32(0);
    u64(offsets[i]);
  }

  while (bytes.length % 32 !== 0) bytes.push(0);
  const dataStart = bytes.length;
  for (let i = 0; i < weights.length; i += 1) {
    while (bytes.length < dataStart + offsets[i]) bytes.push(0);
    for (const value of weights[i].data) f32(value);
  }
  while (bytes.length < dataStart + totalDataBytes) bytes.push(0);
  return Uint8Array.from(bytes);
}

function setup(overrides = {}) {
  const bytes = buildTinyLlamaGGUF();
  const manifest = {
    modelId: "tiny-llama",
    architecture: "llama",
    tokenizerId: "llama-sentencepiece",
    licenseId: "test-fixture-only",
    weightsSha256: digest,
    contextLength: 128,
    vocabSize: 4,
    stopTokenIds: [2],
    ...overrides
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

