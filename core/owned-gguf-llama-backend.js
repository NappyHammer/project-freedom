import { inspectGGUFModel } from "./gguf-model-loader.js";
import { decodeGGUFTensor } from "./gguf-tensor-decoder.js";
import { createLlamaTransformer } from "./llama-transformer.js";
import { createOwnedSentencePieceTokenizer } from "./owned-sentencepiece-tokenizer.js";

const DEFAULT_MAX_MODEL_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_DECODED_ELEMENTS = 32 * 1024 * 1024;

function tensorPlan(config) {
  const { hiddenSize: h, vocabSize: v, attentionHeads: qh, kvHeads: kh,
    headDim: d, intermediateSize: f, layerCount } = config;
  const q = qh * d;
  const kv = kh * d;
  const plan = new Map([
    ["token_embd.weight", [v, h]],
    ["output_norm.weight", [h]]
  ]);
  for (let layer = 0; layer < layerCount; layer += 1) {
    const p = `blk.${layer}.`;
    for (const [suffix, shape] of [
      ["attn_norm.weight", [h]],
      ["attn_q.weight", [q, h]],
      ["attn_k.weight", [kv, h]],
      ["attn_v.weight", [kv, h]],
      ["attn_output.weight", [h, q]],
      ["ffn_norm.weight", [h]],
      ["ffn_gate.weight", [f, h]],
      ["ffn_up.weight", [f, h]],
      ["ffn_down.weight", [h, f]]
    ]) plan.set(p + suffix, shape);
  }
  return plan;
}

function product(shape) {
  return shape.reduce((total, size) => total * size, 1);
}

/**
 * Connect a locally supplied GGUF byte source to Freedom's own Llama/Mistral
 * transformer, tokenizer, and autoregressive controller contracts.
 *
 * readModel and hashBytes are narrow local-platform adapters. They must not
 * fetch remote data. The caller remains responsible for model license review.
 */
export function createOwnedGGUFLlamaBackend({
  readModel,
  hashBytes,
  maxModelBytes = DEFAULT_MAX_MODEL_BYTES,
  maxDecodedElements = DEFAULT_MAX_DECODED_ELEMENTS
} = {}) {
  if (typeof readModel !== "function" || typeof hashBytes !== "function" ||
      !Number.isSafeInteger(maxModelBytes) || maxModelBytes < 1024 ||
      !Number.isSafeInteger(maxDecodedElements) || maxDecodedElements < 1) {
    throw new TypeError("A bounded local model reader, SHA-256 adapter, and valid resource limits are required.");
  }

  let bytes = null;
  let index = null;
  let tokenizer = null;
  let transformer = null;
  let loadedManifest = null;

  async function load({ manifest, signal } = {}) {
    if (transformer) return { loaded: true, modelId: loadedManifest.modelId };
    if (!manifest || !["llama", "mistral"].includes(manifest.architecture) ||
        typeof manifest.weightsSha256 !== "string" ||
        !/^[a-f0-9]{64}$/i.test(manifest.weightsSha256)) {
      throw new TypeError("A fingerprinted Llama model manifest is required.");
    }
    const file = await readModel({ manifest, signal });
    if (!(file instanceof Uint8Array) || file.byteLength > maxModelBytes) {
      throw new RangeError("Local GGUF file exceeds the configured model size limit.");
    }
    const digest = await hashBytes(file, { signal });
    const inspected = inspectGGUFModel({
      bytes: file,
      actualSha256: digest,
      expectedSha256: manifest.weightsSha256,
      maxFileBytes: maxModelBytes
    });
    if (inspected.architecture !== manifest.architecture || !inspected.modelConfig ||
        !inspected.tokenizer || inspected.tokenizer.model !== "llama") {
      throw new TypeError("This local model does not contain the manifest's supported Llama-family architecture and SentencePiece tokenizer metadata.");
    }
    const config = inspected.modelConfig;
    if (manifest.contextLength !== config.contextLength ||
        manifest.vocabSize !== config.vocabSize) {
      throw new TypeError("Model manifest does not match the inspected GGUF metadata.");
    }
    const plan = tensorPlan(config);
    const descriptors = new Map(inspected.tensors.map(tensor => [tensor.name, tensor]));
    let totalElements = 0;
    for (const [name, expectedShape] of plan) {
      const descriptor = descriptors.get(name);
      if (!descriptor || descriptor.shape.length !== expectedShape.length ||
          descriptor.shape.some((dimension, index) =>
            dimension !== expectedShape[expectedShape.length - 1 - index])) {
        throw new TypeError(`GGUF tensor shape is missing or incompatible: ${name}`);
      }
      totalElements += product(expectedShape);
      if (!Number.isSafeInteger(totalElements) || totalElements > maxDecodedElements) {
        throw new RangeError("Llama model exceeds the configured decoded-weight memory budget.");
      }
    }

    // GGUF tied-embedding models omit output.weight and reuse token_embd.weight.
    // Validate and budget a separate output matrix only when the file supplies one.
    const outputDescriptor = descriptors.get("output.weight");
    if (outputDescriptor) {
      const outputShape = [config.vocabSize, config.hiddenSize];
      if (outputDescriptor.shape.length !== outputShape.length ||
          outputDescriptor.shape.some((dimension, index) =>
            dimension !== outputShape[outputShape.length - 1 - index])) {
        throw new TypeError("GGUF output.weight tensor shape is incompatible.");
      }
      totalElements += product(outputShape);
      if (!Number.isSafeInteger(totalElements) || totalElements > maxDecodedElements) {
        throw new RangeError("Llama model exceeds the configured decoded-weight memory budget.");
      }
    }

    const weights = new Map();
    for (const [name, expectedShape] of plan) {
      const decoded = decodeGGUFTensor({ bytes: file, index: inspected, tensorName: name });
      const modelShape = [...decoded.shape].reverse();
      if (modelShape.some((dimension, index) => dimension !== expectedShape[index])) {
        throw new TypeError(`Decoded GGUF tensor shape is incompatible: ${name}`);
      }
      weights.set(name, Object.freeze({
        data: decoded.data,
        shape: Object.freeze(modelShape)
      }));
    }
    if (outputDescriptor) {
      const decoded = decodeGGUFTensor({ bytes: file, index: inspected, tensorName: "output.weight" });
      const modelShape = [...decoded.shape].reverse();
      if (modelShape[0] !== config.vocabSize || modelShape[1] !== config.hiddenSize) {
        throw new TypeError("Decoded GGUF output.weight tensor shape is incompatible.");
      }
      weights.set("output.weight", Object.freeze({
        data: decoded.data,
        shape: Object.freeze(modelShape)
      }));
    }

    const nextTokenizer = createOwnedSentencePieceTokenizer({ model: inspected });
    const nextTransformer = createLlamaTransformer({
      config: { ...config },
      weights
    });
    bytes = file;
    index = inspected;
    tokenizer = nextTokenizer;
    transformer = nextTransformer;
    loadedManifest = manifest;
    return { loaded: true, modelId: manifest.modelId };
  }

  function forward({ inputTokens, cache = null, signal } = {}) {
    if (!transformer || !Array.isArray(inputTokens) || inputTokens.length < 1) {
      throw new Error("A loaded model and at least one input token are required.");
    }
    if (signal?.aborted) {
      const error = new Error("Inference was cancelled.");
      error.name = "AbortError";
      throw error;
    }
    let currentCache = cache;
    let result = null;
    for (const tokenId of inputTokens) {
      if (signal?.aborted) {
        const error = new Error("Inference was cancelled.");
        error.name = "AbortError";
        throw error;
      }
      const position = currentCache?.position ?? 0;
      result = transformer.forward({ tokenId, position, cache: currentCache });
      currentCache = result.cache;
    }
    return { logits: result.logits.data, cache: currentCache };
  }

  async function dispose() {
    transformer = null;
    tokenizer = null;
    index = null;
    bytes = null;
    loadedManifest = null;
  }

  return Object.freeze({
    owner: "project-freedom",
    execution: "local",
    networkAccess: false,
    load,
    forward,
    dispose,
    get tokenizer() { return tokenizer; },
    get modelInfo() {
      return index ? Object.freeze({
        name: index.name,
        architecture: index.architecture,
        config: index.modelConfig,
        weightsSha256: index.weightsSha256
      }) : null;
    }
  });
}
