import test from "node:test";
import assert from "node:assert/strict";
import { createOwnedInferenceEngine } from "../core/owned-inference-engine.js";

const manifest = {
  modelId: "freedom-test-model",
  architecture: "decoder-transformer-test",
  tokenizerId: "freedom-byte-test",
  licenseId: "test-license",
  weightsSha256: "a".repeat(64),
  contextLength: 32,
  vocabSize: 4,
  stopTokenIds: [3]
};
function mockBackend(logitSequence = [[0, 3, 1, -1]]) {
  let call = 0;
  const calls = [];
  return {
    owner: "project-freedom",
    execution: "local",
    networkAccess: false,
    calls,
    async load() { return { loaded: true }; },
    async forward(input) {
      calls.push(input);
      const logits = logitSequence[Math.min(call, logitSequence.length - 1)];
      call += 1;
      return { logits: Float32Array.from(logits), cache: { step: call } };
    },
    async dispose() { calls.push("disposed"); }
  };
}
function mockTokenizer() {
  return {
    owner: "project-freedom",
    encode: async text => [...text].map(character => character.charCodeAt(0) % 3),
    decode: async ids => ids.map(id => ["a", "b", "c"][id]).join("")
  };
}
function create(backend = mockBackend(), overrides = {}) {
  return createOwnedInferenceEngine({
    backend,
    tokenizer: mockTokenizer(),
    manifest,
    ...overrides
  });
}

test("requires explicitly Freedom-owned local backend and tokenizer", () => {
  assert.throws(() => create({ ...mockBackend(), owner: "third-party" }), /Freedom-owned local tensor backend/);
  assert.throws(() => create(mockBackend(), {
    tokenizer: { ...mockTokenizer(), owner: "third-party" }
  }), /Freedom-owned tokenizer/);
});

test("loads and generates with an owned sampling loop and incremental KV cache", async () => {
  const backend = mockBackend([[0, 5, 1, -1], [0, 5, 1, -1], [0, 5, 1, -1]]);
  const engine = create(backend);
  assert.equal((await engine.load()).loaded, true);
  const tokens = [];
  const result = await engine.generate("prompt", {
    maxTokens: 2,
    temperature: 0,
    onToken: item => tokens.push(item)
  });
  assert.equal(result.text, "bb");
  assert.equal(result.finishReason, "length");
  assert.deepEqual(backend.calls[1].inputTokens.length, 1);
  assert.equal(tokens.length, 2);
  await engine.unload();
  assert.equal(engine.loaded, false);
  assert.equal(backend.calls.at(-1), "disposed");
});

test("honors stop tokens, context limits, and cancellation", async () => {
  const stopBackend = mockBackend([[0, 0, 0, 10]]);
  const stopEngine = create(stopBackend);
  await stopEngine.load();
  const stopped = await stopEngine.generate("x", { temperature: 0 });
  assert.equal(stopped.finishReason, "stop");
  assert.equal(stopped.tokenIds.length, 0);

  await assert.rejects(() => stopEngine.generate("x".repeat(40)), /model context/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => stopEngine.generate("x", { signal: controller.signal }), error => error.name === "AbortError");
});

test("rejects invalid manifests, logits, and generation settings", async () => {
  assert.throws(() => create(mockBackend(), {
    manifest: { ...manifest, weightsSha256: "bad" }
  }), /manifest/);
  const engine = create(mockBackend([[0, Number.NaN, 0, 0]]));
  await engine.load();
  await assert.rejects(() => engine.generate("x"), /finite numbers/);
  await assert.rejects(() => engine.generate("x", { topP: 0 }), /supported bounds/);
});

test("does not permit concurrent generations or unload during generation", async () => {
  let release;
  const backend = mockBackend();
  backend.forward = async () => {
    await new Promise(resolve => { release = resolve; });
    return { logits: Float32Array.from([0, 5, 1, -1]) };
  };
  const engine = create(backend);
  await engine.load();
  const running = engine.generate("x", { maxTokens: 1, temperature: 0 });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(() => engine.generate("x"), /already has an active generation/);
  await assert.rejects(() => engine.unload(), /during active generation/);
  release();
  await running;
  await engine.unload();
});


test("sampling is deterministic for a fixed seed and respects the model context window", async () => {
  const sequence = [[0, 4, 3, -2], [0, 1, 5, -2], [0, 4, 3, -2]];
  const first = create(mockBackend(sequence));
  const second = create(mockBackend(sequence));
  await first.load();
  await second.load();
  const options = { maxTokens: 5, temperature: 0.8, topK: 2, topP: 0.8, seed: 1234 };
  const [a, b] = await Promise.all([
    first.generate("x", options),
    second.generate("x", options)
  ]);
  assert.deepEqual(a.tokenIds, b.tokenIds);

  const limited = create(mockBackend([[0, 4, 3, -2]]));
  await limited.load();
  const result = await limited.generate("x".repeat(31), {
    maxTokens: 5,
    temperature: 0
  });
  assert.equal(result.tokenIds.length, 1);
  assert.equal(result.finishReason, "length");
});
