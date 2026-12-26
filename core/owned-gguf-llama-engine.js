import { createOwnedInferenceEngine } from "./owned-inference-engine.js";
import { createOwnedGGUFLlamaBackend } from "./owned-gguf-llama-backend.js";

/**
 * Construct a complete first-party Llama generation controller from a local
 * GGUF byte reader and local SHA-256 adapter.
 */
export function createOwnedGGUFLlamaEngine({
  readModel,
  hashBytes,
  manifest,
  maxModelBytes,
  maxDecodedElements,
  maxContextTokens,
  maxGenerationTokens
} = {}) {
  const backend = createOwnedGGUFLlamaBackend({
    readModel,
    hashBytes,
    maxModelBytes,
    maxDecodedElements
  });
  const tokenizer = Object.freeze({
    owner: "project-freedom",
    encode(text) {
      if (!backend.tokenizer) throw new Error("Load the local model before tokenizing.");
      return backend.tokenizer.encode(text);
    },
    decode(ids) {
      if (!backend.tokenizer) throw new Error("Load the local model before decoding.");
      return backend.tokenizer.decode(ids);
    }
  });
  const engine = createOwnedInferenceEngine({
    backend,
    tokenizer,
    manifest,
    maxContextTokens,
    maxGenerationTokens
  });
  return Object.freeze({
    model: engine.model,
    get loaded() { return engine.loaded; },
    load: engine.load,
    generate: engine.generate,
    unload: engine.unload,
    get backendInfo() { return backend.modelInfo; }
  });
}
