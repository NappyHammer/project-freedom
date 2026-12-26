import test from "node:test";
import assert from "node:assert/strict";
import { createOwnedSentencePieceTokenizer } from "../core/owned-sentencepiece-tokenizer.js";

function model({ tokens, scores, tokenTypes, specialTokenIds = {}, addBosToken = false }) {
  return {
    format: "gguf",
    name: "tokenizer-test",
    tokenizer: { model: "llama", tokens, scores, tokenTypes, specialTokenIds, addBosToken }
  };
}

test("encodes and decodes ordinary SentencePiece text with the configured BOS token", async () => {
  const tokenizer = createOwnedSentencePieceTokenizer({
    model: model({
      tokens: ["<unk>", "<s>", "</s>", "▁hi"],
      scores: [0, 0, 0, 2],
      tokenTypes: [2, 3, 3, 1],
      specialTokenIds: { unknown: 0, bos: 1, eos: 2 },
      addBosToken: true
    })
  });

  const encoded = await tokenizer.encode("hi");
  assert.deepEqual(encoded, [1, 3]);
  assert.equal(await tokenizer.decode(encoded), "hi");
});

test("compares vocabulary pieces against byte fallback instead of always taking a match", async () => {
  const byteTokens = Array.from({ length: 256 }, (_, byte) =>
    "<0x" + byte.toString(16).padStart(2, "0") + ">");
  const tokens = ["<unk>", "<s>", "</s>", "▁é", ...byteTokens];
  const tokenTypes = [2, 3, 3, 1, ...byteTokens.map(() => 6)];
  const scores = [0, 0, 0, -10000, ...byteTokens.map(() => 0)];
  const tokenizer = createOwnedSentencePieceTokenizer({
    model: model({
      tokens,
      scores,
      tokenTypes,
      specialTokenIds: { unknown: 0, bos: 1, eos: 2 },
      addBosToken: true
    })
  });

  const encoded = await tokenizer.encode("é");
  const expectedBytes = Array.from(new TextEncoder().encode("▁é"), byte => 4 + byte);
  assert.deepEqual(encoded, [1, ...expectedBytes]);
  assert.equal(await tokenizer.decode(encoded), "é");
});

test("rejects unsupported tokenizer families and malformed vocabulary metadata", () => {
  assert.throws(() => createOwnedSentencePieceTokenizer({
    model: { format: "gguf", tokenizer: { model: "gpt2", tokens: ["a", "b"] } }
  }), /supported llama SentencePiece/);

  assert.throws(() => createOwnedSentencePieceTokenizer({
    model: model({
      tokens: ["<unk>", "a"],
      scores: [0],
      tokenTypes: [2, 1]
    })
  }), /metadata is invalid/);
});

test("rejects invalid token IDs during decode", async () => {
  const tokenizer = createOwnedSentencePieceTokenizer({
    model: model({
      tokens: ["<unk>", "<s>", "</s>", "▁hi"],
      scores: [0, 0, 0, 2],
      tokenTypes: [2, 3, 3, 1],
      specialTokenIds: { unknown: 0, bos: 1, eos: 2 }
    })
  });
  await assert.rejects(() => tokenizer.decode([4]), /valid token IDs/);
});
