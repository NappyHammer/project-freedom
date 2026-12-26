import test from "node:test";
import assert from "node:assert/strict";
import { createOwnedSentencePieceTokenizer } from "../core/owned-sentencepiece-tokenizer.js";

function model(overrides = {}) {
  const tokens = [
    "<unk>", "<s>", "</s>", "▁hello", "▁world", "▁", "h", "e", "l", "o",
    "<0xF0>", "<0x9F>", "<0x9A>", "<0x80>"
  ];
  return {
    format: "gguf",
    name: "tiny-llama",
    tokenizer: {
      model: "llama",
      tokens,
      scores: [0, 0, 0, 8, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      tokenTypes: [2, 3, 3, 1, 1, 1, 1, 1, 1, 1, 6, 6, 6, 6],
      specialTokenIds: { unknown: 0, bos: 1, eos: 2 },
      addBosToken: true,
      ...overrides
    }
  };
}

test("requires a supported Freedom-owned GGUF llama tokenizer", () => {
  assert.throws(() => createOwnedSentencePieceTokenizer(), /GGUF model/);
  assert.throws(() => createOwnedSentencePieceTokenizer({
    model: { ...model(), tokenizer: { ...model().tokenizer, model: "gpt2" } }
  }), /supported llama/);
});

test("encodes with SentencePiece whitespace markers and optional BOS token", async () => {
  const tokenizer = createOwnedSentencePieceTokenizer({ model: model() });
  assert.deepEqual(await tokenizer.encode("hello world"), [1, 3, 4]);
  assert.deepEqual(await tokenizer.encode("hello"), [1, 3]);
});

test("uses byte fallback for unknown Unicode characters and decodes them", async () => {
  const tokenizer = createOwnedSentencePieceTokenizer({ model: model() });
  const ids = await tokenizer.encode("🚀");
  assert.deepEqual(ids, [1, 5, 10, 11, 12, 13]);
  assert.equal(await tokenizer.decode(ids), "🚀");
});

test("decodes SentencePiece markers and skips control tokens", async () => {
  const tokenizer = createOwnedSentencePieceTokenizer({ model: model() });
  assert.equal(await tokenizer.decode([1, 3, 4, 2]), "hello world");
});

test("rejects malformed vocabulary and invalid token IDs", async () => {
  const invalid = model();
  invalid.tokenizer.scores = [0];
  assert.throws(() => createOwnedSentencePieceTokenizer({ model: invalid }), /vocabulary metadata/);
  const tokenizer = createOwnedSentencePieceTokenizer({ model: model() });
  await assert.rejects(() => tokenizer.decode([999]), /valid token IDs/);
  await assert.rejects(() => tokenizer.encode("  "), /non-empty text/);
});
