import test from "node:test";
import assert from "node:assert/strict";
import {
  add, applyRotaryEmbedding, createTensor, embeddingLookup,
  groupedQueryAttention, matmul, multiply, rmsNorm, silu, softmax
} from "../core/tensor-ops.js";

test("tensor construction enforces shape, finite values and allocation bounds", () => {
  assert.deepEqual(createTensor([1, 2, 3, 4], [2, 2]).shape, [2, 2]);
  assert.throws(() => createTensor([1, 2], [3]), /length/);
  assert.throws(() => createTensor([1, Infinity], [2]), /finite/);
  assert.throws(() => createTensor([1], [Number.MAX_SAFE_INTEGER, 2]), /element limit/);
});

test("matrix multiplication returns expected row-major product", () => {
  const result = matmul(createTensor([1, 2, 3, 4, 5, 6], [2, 3]),
    createTensor([7, 8, 9, 10, 11, 12], [3, 2]));
  assert.deepEqual([...result.data], [58, 64, 139, 154]);
  assert.throws(() => matmul(createTensor([1, 2], [1, 2]), createTensor([1, 2], [1, 2])), /incompatible/);
});

test("elementwise operations reject shape mismatch", () => {
  const a = createTensor([1, 2], [2]);
  const b = createTensor([3, 4], [2]);
  assert.deepEqual([...add(a, b).data], [4, 6]);
  assert.deepEqual([...multiply(a, b).data], [3, 8]);
  assert.throws(() => add(a, createTensor([1, 2], [1, 2])), /match/);
});

test("RMSNorm normalizes each final-dimension row", () => {
  const result = rmsNorm(createTensor([3, 4, 0, 2], [2, 2]), createTensor([1, 1], [2]), 1e-6);
  assert.ok(Math.abs(result.data[0] - 0.848528) < 1e-5);
  assert.ok(Math.abs(result.data[1] - 1.131371) < 1e-5);
  assert.ok(Math.abs(result.data[2]) < 1e-6);
  assert.ok(Math.abs(result.data[3] - 1.414213) < 1e-5);
});

test("softmax is stable for large logits and sums to one", () => {
  const result = softmax(createTensor([10000, 10001, 9999], [3]));
  assert.ok([...result.data].every(Number.isFinite));
  assert.ok(Math.abs([...result.data].reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.ok(result.data[1] > result.data[0]);
});

test("SiLU and embedding lookup return isolated outputs", () => {
  const source = createTensor([-1, 0, 1, 2], [2, 2]);
  assert.ok(silu(source).data[0] < 0);
  assert.equal(silu(source).data[2] > 0, true);
  const table = createTensor([1, 2, 3, 4, 5, 6], [3, 2]);
  const row = embeddingLookup(table, 1);
  assert.deepEqual([...row.data], [3, 4]);
  row.data[0] = 99;
  assert.equal(table.data[2], 3);
  assert.throws(() => embeddingLookup(table, 3), /outside/);
});

test("rotary embedding rotates pairs at the requested position", () => {
  const result = applyRotaryEmbedding(createTensor([1, 0, 0, 1], [1, 4]),
    { position: 1, heads: 1, headDim: 4 });
  assert.ok(Math.abs(result.data[0] - Math.cos(1)) < 1e-6);
  assert.ok(Math.abs(result.data[1] - Math.sin(1)) < 1e-6);
  assert.ok(Math.abs(result.data[2] + Math.sin(0.01)) < 1e-6);
  assert.ok(Math.abs(result.data[3] - Math.cos(0.01)) < 1e-6);
});

test("grouped-query attention maps query heads to shared KV heads", () => {
  const query = createTensor([1, 0, 0, 1], [2, 2]);
  const keys = createTensor([1, 0, 0, 1, 1, 1], [3, 1, 2]);
  const values = createTensor([2, 0, 0, 2, 4, 4], [3, 1, 2]);
  const result = groupedQueryAttention(query, keys, values,
    { queryHeads: 2, kvHeads: 1, headDim: 2 });
  assert.deepEqual(result.shape, [2, 2]);
  assert.ok(result.data[0] > 0 && result.data[1] > 0);
  assert.ok(result.data[2] > 0 && result.data[3] > 0);
  assert.throws(() => groupedQueryAttention(query, keys, values,
    { queryHeads: 3, kvHeads: 2, headDim: 2 }), /dimensions/);
});
