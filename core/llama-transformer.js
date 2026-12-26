import {
  add, applyRotaryEmbedding, createTensor, embeddingLookup,
  groupedQueryAttention, multiply, rmsNorm, silu
} from "./tensor-ops.js";

const MAX_LAYERS = 128;
const MAX_WIDTH = 32768;

function positiveInteger(value, name, max = MAX_WIDTH) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new TypeError(`Llama ${name} must be a positive integer no greater than ${max}.`);
  }
  return value;
}

function readConfig(config) {
  if (!config || typeof config !== "object") throw new TypeError("A Llama model configuration is required.");
  const hiddenSize = positiveInteger(config.hiddenSize, "hidden size");
  const layerCount = positiveInteger(config.layerCount, "layer count", MAX_LAYERS);
  const attentionHeads = positiveInteger(config.attentionHeads, "attention head count");
  const kvHeads = positiveInteger(config.kvHeads, "KV head count");
  const intermediateSize = positiveInteger(config.intermediateSize, "intermediate size");
  const vocabSize = positiveInteger(config.vocabSize, "vocabulary size");
  const contextLength = positiveInteger(config.contextLength ?? 4096, "context length", 1_000_000);
  const slidingWindow = config.slidingWindow == null
    ? null : positiveInteger(config.slidingWindow, "sliding window", contextLength);
  const headDim = config.headDim ?? hiddenSize / attentionHeads;
  positiveInteger(headDim, "head dimension");
  const ropeTheta = config.ropeTheta ?? 10000;
  if (hiddenSize !== attentionHeads * headDim || attentionHeads % kvHeads !== 0 ||
      headDim % 2 !== 0 || !Number.isFinite(ropeTheta) || ropeTheta <= 0) {
    throw new TypeError("Llama dimensions or rotary configuration are inconsistent.");
  }
  return Object.freeze({
    hiddenSize, layerCount, attentionHeads, kvHeads, headDim,
    intermediateSize, vocabSize, contextLength, ropeTheta, slidingWindow
  });
}

function cloneWeight(weights, name, shape, fallbackName = null) {
  const read = key => weights instanceof Map ? weights.get(key) : weights?.[key];
  const value = read(name) ?? (fallbackName ? read(fallbackName) : undefined);
  if (!value || !(value.data instanceof Float32Array) ||
      !Array.isArray(value.shape) || value.shape.length !== shape.length ||
      value.shape.some((dimension, index) => dimension !== shape[index]) ||
      value.data.length !== shape.reduce((a, b) => a * b, 1)) {
    throw new TypeError(`Missing or malformed Llama weight: ${name}.`);
  }
  return createTensor(value.data, shape);
}

function linear(input, weight) {
  const inputSize = input.data.length;
  const [outputSize, declaredInputSize] = weight.shape;
  if (weight.shape.length !== 2 || declaredInputSize !== inputSize) {
    throw new RangeError("Llama projection dimensions do not match.");
  }
  const output = new Float32Array(outputSize);
  for (let row = 0; row < outputSize; row += 1) {
    const offset = row * inputSize;
    let sum = 0;
    for (let column = 0; column < inputSize; column += 1) {
      sum += weight.data[offset + column] * input.data[column];
    }
    output[row] = sum;
  }
  return createTensor(output, [outputSize], { copy: false });
}

function appendCache(previous, addition, width) {
  const output = new Float32Array(previous.length + addition.length);
  output.set(previous);
  output.set(addition, previous.length);
  if (output.length % width !== 0) throw new RangeError("Llama KV cache width is inconsistent.");
  return output;
}

/**
 * First-party single-token Llama-family transformer execution (Llama/Mistral).
 * Weights must already be decoded into conventional row-major shapes:
 * embeddings [vocabulary, hidden], projections [output, input].
 * GGUF-native dimensions are reversed when adapting decoded tensors.
 */
export function createLlamaTransformer({ config, weights } = {}) {
  const model = readConfig(config);
  const { hiddenSize, layerCount, attentionHeads, kvHeads, headDim,
    intermediateSize, vocabSize, ropeTheta } = model;
  const kvWidth = kvHeads * headDim;
  const qWidth = attentionHeads * headDim;
  const tokenEmbedding = cloneWeight(weights, "token_embd.weight", [vocabSize, hiddenSize]);
  const outputWeight = weights instanceof Map ? weights.get("output.weight") : weights?.["output.weight"];
  // Tied embeddings share one validated tensor; do not allocate a second copy.
  const output = outputWeight
    ? cloneWeight(weights, "output.weight", [vocabSize, hiddenSize])
    : tokenEmbedding;
  const prepared = {
    tokenEmbedding,
    outputNorm: cloneWeight(weights, "output_norm.weight", [hiddenSize]),
    output,
    layers: []
  };

  for (let layer = 0; layer < layerCount; layer += 1) {
    const prefix = `blk.${layer}.`;
    prepared.layers.push(Object.freeze({
      attentionNorm: cloneWeight(weights, prefix + "attn_norm.weight", [hiddenSize]),
      query: cloneWeight(weights, prefix + "attn_q.weight", [qWidth, hiddenSize]),
      key: cloneWeight(weights, prefix + "attn_k.weight", [kvWidth, hiddenSize]),
      value: cloneWeight(weights, prefix + "attn_v.weight", [kvWidth, hiddenSize]),
      attentionOutput: cloneWeight(weights, prefix + "attn_output.weight", [hiddenSize, qWidth]),
      ffnNorm: cloneWeight(weights, prefix + "ffn_norm.weight", [hiddenSize]),
      gate: cloneWeight(weights, prefix + "ffn_gate.weight", [intermediateSize, hiddenSize]),
      up: cloneWeight(weights, prefix + "ffn_up.weight", [intermediateSize, hiddenSize]),
      down: cloneWeight(weights, prefix + "ffn_down.weight", [hiddenSize, intermediateSize])
    }));
  }

  function forward({ tokenId, position, cache = null } = {}) {
    if (!Number.isInteger(tokenId) || tokenId < 0 || tokenId >= vocabSize ||
        !Number.isSafeInteger(position) || position < 0 || position >= model.contextLength) {
      throw new RangeError("Llama token ID or position is outside the supported range.");
    }
    if (cache !== null && (!cache || cache.position !== position ||
        !Array.isArray(cache.layers) || cache.layers.length !== layerCount)) {
      throw new TypeError("Llama KV cache does not match the requested position or model.");
    }

    let hidden = embeddingLookup(prepared.tokenEmbedding, tokenId);
    const nextLayers = [];

    for (let layerIndex = 0; layerIndex < layerCount; layerIndex += 1) {
      const layer = prepared.layers[layerIndex];
      const prior = cache?.layers[layerIndex] ?? {
        keys: new Float32Array(0), values: new Float32Array(0)
      };
      const expectedCacheTokens = model.slidingWindow === null
        ? position : Math.min(position, model.slidingWindow);
      if (!(prior.keys instanceof Float32Array) || !(prior.values instanceof Float32Array) ||
          prior.keys.length !== expectedCacheTokens * kvWidth ||
          prior.values.length !== expectedCacheTokens * kvWidth) {
        throw new TypeError("Llama KV cache tensor dimensions are invalid.");
      }

      const normalized = rmsNorm(hidden, layer.attentionNorm);
      const query = createTensor(linear(normalized, layer.query).data, [attentionHeads, headDim], { copy: false });
      const key = createTensor(linear(normalized, layer.key).data, [kvHeads, headDim], { copy: false });
      const value = createTensor(linear(normalized, layer.value).data, [kvHeads, headDim], { copy: false });
      const rotatedQuery = applyRotaryEmbedding(query, {
        position, heads: attentionHeads, headDim, theta: ropeTheta
      });
      const rotatedKey = applyRotaryEmbedding(key, {
        position, heads: kvHeads, headDim, theta: ropeTheta
      });
      const keys = appendCache(prior.keys, rotatedKey.data, kvWidth);
      const values = appendCache(prior.values, value.data, kvWidth);
      const retainedStart = model.slidingWindow === null
        ? 0 : Math.max(0, keys.length / kvWidth - model.slidingWindow);
      const attentionKeys = keys.subarray(retainedStart * kvWidth);
      const attentionValues = values.subarray(retainedStart * kvWidth);
      const attentionLength = attentionKeys.length / kvWidth;
      const attended = groupedQueryAttention(
        rotatedQuery,
        createTensor(attentionKeys, [attentionLength, kvHeads, headDim], { copy: false }),
        createTensor(attentionValues, [attentionLength, kvHeads, headDim], { copy: false }),
        { queryHeads: attentionHeads, kvHeads, headDim }
      );
      const attentionVector = createTensor(attended.data, [qWidth], { copy: false });
      hidden = add(hidden, linear(attentionVector, layer.attentionOutput));

      const ffnInput = rmsNorm(hidden, layer.ffnNorm);
      const gate = silu(linear(ffnInput, layer.gate));
      const up = linear(ffnInput, layer.up);
      hidden = add(hidden, linear(multiply(gate, up), layer.down));
      // Sliding-window models retain only the keys/values needed by the next step.
      nextLayers.push(Object.freeze({
        keys: model.slidingWindow === null ? keys : Float32Array.from(attentionKeys),
        values: model.slidingWindow === null ? values : Float32Array.from(attentionValues)
      }));
    }

    const logits = linear(rmsNorm(hidden, prepared.outputNorm), prepared.output);
    return Object.freeze({
      logits,
      cache: Object.freeze({ position: position + 1, layers: Object.freeze(nextLayers) })
    });
  }

  return Object.freeze({ config: model, forward });
}
