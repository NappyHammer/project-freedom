import test from "node:test";
import assert from "node:assert/strict";
import { createTensor } from "../core/tensor-ops.js";
import { createLlamaTransformer } from "../core/llama-transformer.js";

function tinyModel(overrides = {}) {
  const config = {
    hiddenSize: 4, layerCount: 1, attentionHeads: 2, kvHeads: 1,
    headDim: 2, intermediateSize: 4, vocabSize: 6, contextLength: 2, ropeTheta: 10000,
    ...overrides
  };
  const weights = {};
  const put = (name, shape, seed = 0.02) => {
    const count = shape.reduce((a, b) => a * b, 1);
    const values = new Float32Array(count);
    for (let i = 0; i < count; i += 1) values[i] = ((i % 7) - 3) * seed;
    weights[name] = createTensor(values, shape);
  };
  put("token_embd.weight", [6, 4]);
  put("output_norm.weight", [4], 0.5);
  put("output.weight", [6, 4]);
  put("blk.0.attn_norm.weight", [4], 0.5);
  put("blk.0.attn_q.weight", [4, 4]);
  put("blk.0.attn_k.weight", [2, 4]);
  put("blk.0.attn_v.weight", [2, 4]);
  put("blk.0.attn_output.weight", [4, 4]);
  put("blk.0.ffn_norm.weight", [4], 0.5);
  put("blk.0.ffn_gate.weight", [4, 4]);
  put("blk.0.ffn_up.weight", [4, 4]);
  put("blk.0.ffn_down.weight", [4, 4]);
  return { config, weights };
}

test("executes a Llama transformer token and returns finite vocabulary logits", () => {
  const model = createLlamaTransformer(tinyModel());
  const result = model.forward({ tokenId: 2, position: 0 });
  assert.deepEqual(result.logits.shape, [6]);
  assert.equal(result.logits.data.length, 6);
  assert.ok([...result.logits.data].every(Number.isFinite));
  assert.equal(result.cache.position, 1);
  assert.equal(result.cache.layers.length, 1);
  assert.equal(result.cache.layers[0].keys.length, 2);
});

test("advances grouped-query KV cache across successive tokens", () => {
  const model = createLlamaTransformer(tinyModel());
  const first = model.forward({ tokenId: 1, position: 0 });
  const second = model.forward({ tokenId: 3, position: 1, cache: first.cache });
  assert.equal(second.cache.position, 2);
  assert.equal(second.cache.layers[0].keys.length, 4);
  assert.equal(second.cache.layers[0].values.length, 4);
  assert.ok([...second.logits.data].every(Number.isFinite));
});

test("rejects inconsistent dimensions, missing weights, invalid tokens and cache", () => {
  const { config, weights } = tinyModel();
  assert.throws(() => createLlamaTransformer({
    config: { ...config, attentionHeads: 3 }, weights
  }), /dimensions|rotary/);
  const incomplete = { ...weights };
  delete incomplete["blk.0.ffn_down.weight"];
  assert.throws(() => createLlamaTransformer({ config, weights: incomplete }), /ffn_down/);
  const model = createLlamaTransformer({ config, weights });
  assert.throws(() => model.forward({ tokenId: 9, position: 0 }), /token ID/);
  assert.throws(() => model.forward({ tokenId: 1, position: 1 }), /KV cache/);
  assert.throws(() => model.forward({ tokenId: 1, position: 2 }), /token ID or position/);
});

test("Mistral sliding-window attention excludes keys older than the configured window", () => {
  const { config, weights } = tinyModel();
  const full = createLlamaTransformer({ config, weights });
  const sliding = createLlamaTransformer({ config: { ...config, slidingWindow: 1 }, weights });
  const fullFirst = full.forward({ tokenId: 1, position: 0 });
  const slidingFirst = sliding.forward({ tokenId: 1, position: 0 });
  const fullSecond = full.forward({ tokenId: 3, position: 1, cache: fullFirst.cache });
  const slidingSecond = sliding.forward({ tokenId: 3, position: 1, cache: slidingFirst.cache });
  assert.notDeepEqual([...slidingSecond.logits.data], [...fullSecond.logits.data]);
  assert.equal(slidingSecond.cache.layers[0].keys.length, 2);
});

test("Mistral sliding-window KV cache remains bounded across long generation", () => {
  const { config, weights } = tinyModel();
  const model = createLlamaTransformer({
    config: { ...config, contextLength: 8, slidingWindow: 2 },
    weights
  });
  let cache = null;
  for (let position = 0; position < 7; position += 1) {
    const result = model.forward({ tokenId: position % 6, position, cache });
    cache = result.cache;
    assert.equal(cache.position, position + 1);
    assert.equal(cache.layers[0].keys.length, Math.min(position + 1, 2) * 2);
    assert.equal(cache.layers[0].values.length, Math.min(position + 1, 2) * 2);
  }
});

test("rejects a sliding window larger than the configured context", () => {
  const { config, weights } = tinyModel();
  assert.throws(() => createLlamaTransformer({
    config: { ...config, slidingWindow: config.contextLength + 1 }, weights
  }), /sliding window/);
});

test("copies caller weights so later external mutation cannot change the model", () => {
  const { config, weights } = tinyModel();
  const model = createLlamaTransformer({ config, weights });
  const before = [...model.forward({ tokenId: 2, position: 0 }).logits.data];
  weights["token_embd.weight"].data.fill(1000);
  const after = [...model.forward({ tokenId: 2, position: 0 }).logits.data];
  assert.deepEqual(after, before);
});
