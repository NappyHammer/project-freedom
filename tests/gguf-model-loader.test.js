import test from "node:test";
import assert from "node:assert/strict";
import { inspectGGUFModel } from "../core/gguf-model-loader.js";

const hash = "a".repeat(64);
function tokenizerFixture({ includeModelConfig = false, attentionHeads = 2 } = {}) {
  const bytes = new Uint8Array(1024);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  const u32 = value => { view.setUint32(offset, value, true); offset += 4; };
  const u64 = value => { view.setBigUint64(offset, BigInt(value), true); offset += 8; };
  const string = value => {
    const encoded = new TextEncoder().encode(value);
    u64(encoded.length); bytes.set(encoded, offset); offset += encoded.length;
  };
  const metadataString = (key, value) => { string(key); u32(8); string(value); };
  const metadataArray = (key, elementType, values, write) => {
    string(key); u32(9); u32(elementType); u64(values.length);
    for (const value of values) write(value);
  };
  u32(0x46554747); u32(3); u64(1); u64(includeModelConfig ? 19 : 12);
  metadataString("general.architecture", "llama");
  string("general.alignment"); u32(4); u32(32);
  metadataString("general.name", "tokenizer-test");
  metadataString("tokenizer.ggml.model", "llama");
  metadataArray("tokenizer.ggml.tokens", 8, ["<unk>", "<s>", "</s>", "▁hi"], string);
  metadataArray("tokenizer.ggml.scores", 6, [0, 0, 0, 2], value => { view.setFloat32(offset, value, true); offset += 4; });
  metadataArray("tokenizer.ggml.token_type", 5, [2, 3, 3, 1], value => { view.setInt32(offset, value, true); offset += 4; });
  string("tokenizer.ggml.unknown_token_id"); u32(4); u32(0);
  string("tokenizer.ggml.bos_token_id"); u32(4); u32(1);
  string("tokenizer.ggml.eos_token_id"); u32(4); u32(2);
  string("tokenizer.ggml.add_bos_token"); u32(7); view.setUint8(offset, 1); offset += 1;
  string("tokenizer.ggml.add_eos_token"); u32(7); view.setUint8(offset, 0); offset += 1;
  if (includeModelConfig) {
    const metadataU32 = (key, value) => { string(key); u32(4); u32(value); };
    metadataU32("llama.block_count", 1);
    metadataU32("llama.context_length", 128);
    metadataU32("llama.embedding_length", 4);
    metadataU32("llama.feed_forward_length", 8);
    metadataU32("llama.attention.head_count", attentionHeads);
    metadataU32("llama.attention.head_count_kv", 1);
    string("llama.rope.freq_base"); u32(6); view.setFloat32(offset, 10000, true); offset += 4;
  }
  string("test.weight"); u32(1); u64(4); u32(0); u64(0);
  return bytes;
}

function fixture({ version = 3, alignment = 32, tensorOffset = 0, corruptMagic = false } = {}) {
  const bytes = new Uint8Array(256);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  const u32 = value => { view.setUint32(offset, value, true); offset += 4; };
  const u64 = value => { view.setBigUint64(offset, BigInt(value), true); offset += 8; };
  const string = value => {
    const encoded = new TextEncoder().encode(value);
    u64(encoded.length); bytes.set(encoded, offset); offset += encoded.length;
  };
  u32(corruptMagic ? 0 : 0x46554747);
  u32(version);
  u64(1);
  u64(4);
  string("general.architecture"); u32(8); string("llama");
  string("general.alignment"); u32(4); u32(alignment);
  string("general.name"); u32(8); string("test-model");
  string("tokenizer.ggml.model"); u32(8); string("llama");
  string("token_embd.weight"); u32(2); u64(4); u64(8); u32(0); u64(tensorOffset);
  const dataStart = Math.ceil(offset / alignment) * alignment;
  return { bytes, dataStart };
}

test("inspects a bounded GGUF v3 tensor index and selected metadata", () => {
  const { bytes, dataStart } = fixture();
  const result = inspectGGUFModel({ bytes, actualSha256: hash, expectedSha256: hash });
  assert.equal(result.format, "gguf");
  assert.equal(result.version, 3);
  assert.equal(result.architecture, "llama");
  assert.equal(result.name, "test-model");
  assert.equal(result.tokenizerModel, "llama");
  assert.equal(result.dataStart, dataStart);
  assert.equal(result.tensorCount, 1);
  assert.deepEqual(result.tensors[0].shape, [4, 8]);
  assert.equal(result.tensors[0].offset, 0);
});

test("rejects bad hashes, magic, versions, and invalid alignment", () => {
  const good = fixture().bytes;
  assert.throws(() => inspectGGUFModel({ bytes: good, actualSha256: "b".repeat(64), expectedSha256: hash }), /SHA-256/);
  assert.throws(() => inspectGGUFModel({ bytes: fixture({ corruptMagic: true }).bytes, actualSha256: hash, expectedSha256: hash }), /not GGUF/);
  assert.throws(() => inspectGGUFModel({ bytes: fixture({ version: 2 }).bytes, actualSha256: hash, expectedSha256: hash }), /version 3/);
  assert.throws(() => inspectGGUFModel({ bytes: fixture({ alignment: 3 }).bytes, actualSha256: hash, expectedSha256: hash }), /power of two/);
});

test("rejects truncated files, oversized files, and out-of-range tensor offsets", () => {
  const { bytes } = fixture();
  assert.throws(() => inspectGGUFModel({ bytes: bytes.subarray(0, 12), actualSha256: hash, expectedSha256: hash }), /byte buffer/);
  assert.throws(() => inspectGGUFModel({ bytes, actualSha256: hash, expectedSha256: hash, maxFileBytes: 32 }), /byte buffer/);
  assert.throws(() => inspectGGUFModel({ bytes: fixture({ tensorOffset: 9999 }).bytes, actualSha256: hash, expectedSha256: hash }), /offsets/);
});

test("accepts uppercase SHA-256 fingerprints and returns a frozen tensor index", () => {
  const { bytes } = fixture();
  const result = inspectGGUFModel({ bytes, actualSha256: hash, expectedSha256: hash });
  assert.equal(result.tensors.length, 1);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.tensors), true);
  const badDigest = hash.toUpperCase();
  assert.equal(inspectGGUFModel({ bytes, actualSha256: badDigest, expectedSha256: badDigest }).weightsSha256, hash);
});

test("extracts bounded SentencePiece vocabulary and special-token metadata", () => {
  const result = inspectGGUFModel({
    bytes: tokenizerFixture(),
    actualSha256: hash,
    expectedSha256: hash
  });
  assert.equal(result.tokenizer.model, "llama");
  assert.deepEqual(result.tokenizer.tokens, ["<unk>", "<s>", "</s>", "▁hi"]);
  assert.deepEqual(result.tokenizer.scores, [0, 0, 0, 2]);
  assert.deepEqual(result.tokenizer.tokenTypes, [2, 3, 3, 1]);
  assert.deepEqual(result.tokenizer.specialTokenIds, { unknown: 0, bos: 1, eos: 2 });
  assert.equal(result.tokenizer.addBosToken, true);
  assert.equal(result.tokenizer.addEosToken, false);
});


test("extracts validated Llama model hyperparameters from GGUF metadata", () => {
  const result = inspectGGUFModel({
    bytes: tokenizerFixture({ includeModelConfig: true }),
    actualSha256: hash,
    expectedSha256: hash
  });
  assert.deepEqual(result.modelConfig, {
    architecture: "llama",
    layerCount: 1,
    contextLength: 128,
    hiddenSize: 4,
    intermediateSize: 8,
    attentionHeads: 2,
    kvHeads: 1,
    headDim: 2,
    vocabSize: 4,
    ropeTheta: 10000
  });
});

test("rejects inconsistent Llama head dimensions", () => {
  assert.throws(() => inspectGGUFModel({
    bytes: tokenizerFixture({ includeModelConfig: true, attentionHeads: 3 }),
    actualSha256: hash,
    expectedSha256: hash
  }), /Llama architecture dimensions/);
});
