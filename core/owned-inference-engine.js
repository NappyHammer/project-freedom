const DEFAULT_MAX_CONTEXT = 4096;
const DEFAULT_MAX_GENERATION = 512;

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      typeof manifest.modelId !== "string" || !manifest.modelId.trim() ||
      typeof manifest.architecture !== "string" || !manifest.architecture.trim() ||
      typeof manifest.tokenizerId !== "string" || !manifest.tokenizerId.trim() ||
      typeof manifest.licenseId !== "string" || !manifest.licenseId.trim() ||
      typeof manifest.weightsSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(manifest.weightsSha256) ||
      !Number.isInteger(manifest.contextLength) || manifest.contextLength < 16 ||
      !Number.isInteger(manifest.vocabSize) || manifest.vocabSize < 2) {
    throw new TypeError("A complete, licensed, fingerprinted local model manifest is required.");
  }
  const stopTokenIds = manifest.stopTokenIds ?? [];
  if (!Array.isArray(stopTokenIds) || stopTokenIds.some(id =>
    !Number.isInteger(id) || id < 0 || id >= manifest.vocabSize)) {
    throw new TypeError("Manifest stop-token IDs must be valid vocabulary indexes.");
  }
  return Object.freeze({ ...manifest, stopTokenIds: [...new Set(stopTokenIds)] });
}

function validateBackend(backend) {
  if (!backend || backend.owner !== "project-freedom" ||
      backend.execution !== "local" || backend.networkAccess !== false ||
      typeof backend.load !== "function" || typeof backend.forward !== "function" ||
      typeof backend.dispose !== "function") {
    throw new TypeError("Inference requires a Project Freedom-owned local tensor backend with network access disabled.");
  }
}
function validateTokenizer(tokenizer) {
  if (!tokenizer || tokenizer.owner !== "project-freedom" ||
      typeof tokenizer.encode !== "function" || typeof tokenizer.decode !== "function") {
    throw new TypeError("Inference requires a Project Freedom-owned tokenizer implementation.");
  }
}
function abortIfNeeded(signal) {
  if (!signal?.aborted) return;
  const error = new Error("Inference was cancelled.");
  error.name = "AbortError";
  throw error;
}
function createRandom(seed) {
  let state = (seed >>> 0) || 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}
function validateLogits(logits, vocabSize) {
  if ((!Array.isArray(logits) && !(logits instanceof Float32Array) &&
      !(logits instanceof Float64Array)) || logits.length !== vocabSize) {
    throw new TypeError("Inference backend returned an invalid logits vector.");
  }
  for (let index = 0; index < logits.length; index += 1) {
    if (!Number.isFinite(logits[index])) throw new TypeError("Inference logits must all be finite numbers.");
  }
}
function applyRepetitionPenalty(logits, history, penalty) {
  if (penalty === 1 || history.length === 0) return logits;
  const adjusted = Float64Array.from(logits);
  for (const tokenId of new Set(history.slice(-64))) {
    const value = adjusted[tokenId];
    adjusted[tokenId] = value < 0 ? value * penalty : value / penalty;
  }
  return adjusted;
}
function chooseGreedy(logits) {
  let best = 0;
  for (let index = 1; index < logits.length; index += 1) {
    if (logits[index] > logits[best]) best = index;
  }
  return best;
}
function sampleToken(logits, { temperature, topK, topP, random }) {
  if (temperature === 0) return chooseGreedy(logits);
  const scaled = Array.from(logits, value => value / temperature);
  let max = -Infinity;
  for (const value of scaled) if (value > max) max = value;
  let candidates = scaled.map((value, id) => ({ id, weight: Math.exp(value - max) }));
  if (topK > 0 && topK < candidates.length) {
    candidates.sort((a, b) => b.weight - a.weight);
    candidates = candidates.slice(0, topK);
  } else if (topP < 1) {
    candidates.sort((a, b) => b.weight - a.weight);
  }
  let total = candidates.reduce((sum, item) => sum + item.weight, 0);
  if (!(total > 0) || !Number.isFinite(total)) return chooseGreedy(logits);
  if (topP < 1) {
    let cumulative = 0;
    const filtered = [];
    for (const item of candidates) {
      filtered.push(item);
      cumulative += item.weight / total;
      if (cumulative >= topP) break;
    }
    candidates = filtered;
    total = candidates.reduce((sum, item) => sum + item.weight, 0);
  }
  let threshold = random() * total;
  for (const item of candidates) {
    threshold -= item.weight;
    if (threshold <= 0) return item.id;
  }
  return candidates[candidates.length - 1].id;
}

/**
 * Project Freedom-owned autoregressive generation controller.
 * Tensor math is supplied by a first-party local backend; no remote API or
 * OpenAI-compatible service is part of this contract.
 */
export function createOwnedInferenceEngine({
  backend,
  tokenizer,
  manifest,
  maxContextTokens = DEFAULT_MAX_CONTEXT,
  maxGenerationTokens = DEFAULT_MAX_GENERATION
} = {}) {
  validateBackend(backend);
  validateTokenizer(tokenizer);
  const model = validateManifest(manifest);
  if (!Number.isInteger(maxContextTokens) || maxContextTokens < 16 ||
      !Number.isInteger(maxGenerationTokens) || maxGenerationTokens < 1 ||
      maxGenerationTokens > 4096) {
    throw new TypeError("Inference context and generation limits are invalid.");
  }
  const contextLimit = Math.min(maxContextTokens, model.contextLength);
  let loaded = false;
  let disposed = false;
  let active = false;

  async function load({ signal } = {}) {
    if (disposed) throw new Error("Inference engine has been disposed.");
    if (loaded) return { loaded: true, modelId: model.modelId };
    abortIfNeeded(signal);
    const result = await backend.load({ manifest: model, signal });
    if (result?.loaded !== true) throw new Error("Local inference backend did not confirm model loading.");
    loaded = true;
    return { loaded: true, modelId: model.modelId };
  }

  async function generate(prompt, options = {}) {
    if (disposed || !loaded) throw new Error("A loaded local inference model is required.");
    if (active) throw new Error("This inference engine already has an active generation.");
    if (typeof prompt !== "string" || !prompt.trim()) throw new TypeError("A non-empty prompt is required.");
    const maxTokens = options.maxTokens ?? Math.min(128, maxGenerationTokens);
    const temperature = options.temperature ?? 0.7;
    const topK = options.topK ?? Math.min(40, model.vocabSize);
    const topP = options.topP ?? 0.9;
    const repetitionPenalty = options.repetitionPenalty ?? 1.05;
    const seed = options.seed ?? 1;
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > maxGenerationTokens ||
        !Number.isFinite(temperature) || temperature < 0 || temperature > 2 ||
        !Number.isInteger(topK) || topK < 0 || topK > model.vocabSize ||
        !Number.isFinite(topP) || topP <= 0 || topP > 1 ||
        !Number.isFinite(repetitionPenalty) || repetitionPenalty < 1 || repetitionPenalty > 2 ||
        !Number.isInteger(seed)) {
      throw new TypeError("Generation settings are outside the supported bounds.");
    }
    active = true;
    try {
      abortIfNeeded(options.signal);
      const promptTokens = await tokenizer.encode(prompt);
      if (!Array.isArray(promptTokens) || promptTokens.length < 1 ||
          promptTokens.some(id => !Number.isInteger(id) || id < 0 || id >= model.vocabSize)) {
        throw new TypeError("Tokenizer returned invalid prompt token IDs.");
      }
      if (promptTokens.length >= contextLimit) throw new RangeError("Prompt exceeds the available model context.");
      const tokenLimit = Math.min(maxTokens, contextLimit - promptTokens.length);
      const random = createRandom(seed);
      const generated = [];
      let cache = null;
      let forwardResult = await backend.forward({
        inputTokens: promptTokens,
        cache,
        signal: options.signal
      });
      for (let index = 0; index < tokenLimit; index += 1) {
        abortIfNeeded(options.signal);
        validateLogits(forwardResult?.logits, model.vocabSize);
        const logits = applyRepetitionPenalty(
          forwardResult.logits,
          [...promptTokens, ...generated],
          repetitionPenalty
        );
        const tokenId = sampleToken(logits, { temperature, topK, topP, random });
        if (model.stopTokenIds.includes(tokenId)) {
          const text = await tokenizer.decode(generated);
          if (typeof text !== "string") throw new TypeError("Tokenizer decode must return text.");
          return { text, tokenIds: generated, finishReason: "stop" };
        }
        generated.push(tokenId);
        const text = await tokenizer.decode(generated);
        if (typeof text !== "string") throw new TypeError("Tokenizer decode must return text.");
        if (typeof options.onToken === "function") {
          await options.onToken({ tokenId, index, text });
        }
        if (index + 1 < tokenLimit) {
          cache = forwardResult.cache ?? null;
          forwardResult = await backend.forward({
            inputTokens: [tokenId],
            cache,
            signal: options.signal
          });
        }
      }
      const text = await tokenizer.decode(generated);
      if (typeof text !== "string") throw new TypeError("Tokenizer decode must return text.");
      return { text, tokenIds: generated, finishReason: "length" };
    } finally {
      active = false;
    }
  }

  async function unload() {
    if (active) throw new Error("Cannot unload the model during active generation.");
    if (disposed) return;
    try {
      if (loaded) await backend.dispose();
    } finally {
      loaded = false;
      disposed = true;
    }
  }

  return Object.freeze({
    model: Object.freeze({
      modelId: model.modelId,
      architecture: model.architecture,
      contextLength: model.contextLength,
      vocabSize: model.vocabSize,
      weightsSha256: model.weightsSha256,
      licenseId: model.licenseId
    }),
    get loaded() { return loaded; },
    load,
    generate,
    unload
  });
}
