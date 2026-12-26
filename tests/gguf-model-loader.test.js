import test from "node:test";
import assert from "node:assert/strict";
import { inspectGGUFModel } from "../core/gguf-model-loader.js";
import { buildTinyLlamaGGUF } from "./fixtures/tiny-llama-gguf.js";

const hash = "a".repeat(64);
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

test("extracts and validates the SentencePiece vocabulary and Llama transformer configuration", () => {
  const bytes = buildTinyLlamaGGUF();
  const result = inspectGGUFModel({
    bytes,
    actualSha256: hash,
    expectedSha256: hash
  });
  assert.equal(result.tokenizer.model, "llama");
  assert.equal(result.tokenizer.tokens.length, 4);
  assert.deepEqual(result.tokenizer.specialTokenIds, { unknown: 0, bos: 1, eos: 2 });
  assert.equal(result.tokenizer.addBosToken, true);
  assert.equal(result.tokenizer.addEosToken, false);
  assert.equal(result.modelConfig.architecture, "llama");
  assert.equal(result.modelConfig.layerCount, 1);
  assert.equal(result.modelConfig.contextLength, 128);
  assert.equal(result.modelConfig.hiddenSize, 4);
  assert.equal(result.modelConfig.vocabSize, 4);
  assert.equal(result.modelConfig.headDim, 2);
  assert.equal(result.modelConfig.slidingWindow, null);
});

test("extracts Mistral configuration and its required sliding-window attention bound", () => {
  const bytes = buildTinyLlamaGGUF({ architecture: "mistral", slidingWindow: 64 });
  const result = inspectGGUFModel({ bytes, actualSha256: hash, expectedSha256: hash });
  assert.equal(result.architecture, "mistral");
  assert.equal(result.modelConfig.architecture, "mistral");
  assert.equal(result.modelConfig.slidingWindow, 64);
  assert.equal(result.modelConfig.contextLength, 128);
});

test("rejects incomplete Mistral metadata rather than silently using full attention", () => {
  const bytes = buildTinyLlamaGGUF({ architecture: "mistral" });
  assert.throws(() => inspectGGUFModel({ bytes, actualSha256: hash, expectedSha256: hash }), /mistral architecture metadata is incomplete/);
});
