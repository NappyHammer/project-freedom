import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { inspectGGUFModel } from "../core/gguf-model-loader.js";
import { createOwnedGGUFLlamaEngine } from "../core/owned-gguf-llama-engine.js";

const DEFAULT_MAX_MODEL_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_DECODED_ELEMENTS = 32 * 1024 * 1024;

function abortIfNeeded(signal) {
  if (!signal?.aborted) return;
  const error = new Error("Local model operation was cancelled.");
  error.name = "AbortError";
  throw error;
}
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function createOwnedGGUFModelAdapter({
  engine, manifest, checkFileAvailability,
  maxGenerationTokens = 1024, defaultOutputTokens = 512
} = {}) {
  if (!engine || typeof engine.load !== "function" || typeof engine.generate !== "function" ||
      typeof engine.unload !== "function" || typeof engine.loaded !== "boolean" ||
      !manifest || typeof manifest.modelId !== "string" || !manifest.modelId.trim() ||
      !Number.isInteger(manifest.vocabSize) || manifest.vocabSize < 2 ||
      (checkFileAvailability !== undefined && typeof checkFileAvailability !== "function") ||
      !Number.isInteger(maxGenerationTokens) || maxGenerationTokens < 1 || maxGenerationTokens > 4096 ||
      !Number.isInteger(defaultOutputTokens) || defaultOutputTokens < 1 ||
      defaultOutputTokens > maxGenerationTokens) {
    throw new TypeError("A bounded first-party GGUF engine and validated manifest are required.");
  }
  let disposed = false;
  let queue = Promise.resolve();
  function serialize(operation) {
    const result = queue.then(operation, operation);
    queue = result.catch(() => {});
    return result;
  }
  return Object.freeze({
    id: "freedom.owned-gguf-llama",
    provider: "Project Freedom-owned GGUF Llama/Mistral engine",
    owner: "project-freedom",
    execution: "local",
    networkAccess: false,
    tasks: Object.freeze(["text.generate"]),
    manifest,
    async checkAvailability() {
      if (disposed) return { available: false, reason: "The local GGUF engine has been disposed." };
      if (engine.loaded) return { available: true };
      if (checkFileAvailability) return checkFileAvailability();
      return { available: true, reason: "Project Freedom's first-party local GGUF engine is ready." };
    },
    async generate(request, options = {}) {
      return serialize(async () => {
        if (disposed) throw new Error("The local GGUF engine has been disposed.");
        if (!request || request.task !== "text.generate" ||
            typeof request.prompt !== "string" || !request.prompt.trim()) {
          throw new TypeError("A non-empty text-generation prompt is required.");
        }
        abortIfNeeded(options.signal);
        if (!engine.loaded) await engine.load({ signal: options.signal });
        const requestedTokens = options.maxOutputTokens ?? defaultOutputTokens;
        if (!Number.isInteger(requestedTokens) || requestedTokens < 1) {
          throw new TypeError("maxOutputTokens must be a positive integer.");
        }
        const result = await engine.generate(request.prompt, {
          maxTokens: Math.min(requestedTokens, maxGenerationTokens),
          temperature: options.temperature ?? 0.2,
          topK: options.topK ?? Math.min(40, manifest.vocabSize),
          topP: options.topP ?? 0.9,
          repetitionPenalty: options.repetitionPenalty ?? 1.05,
          seed: options.seed ?? 1,
          signal: options.signal
        });
        if (!result || typeof result.text !== "string") {
          throw new TypeError("The first-party GGUF engine returned an invalid generation result.");
        }
        return { text: result.text, model: manifest.displayName || manifest.modelId };
      });
    },
    async dispose() {
      await queue.catch(() => {});
      if (disposed) return;
      disposed = true;
      if (engine.loaded) await engine.unload();
    }
  });
}

export async function createNodeOwnedGGUFModelAdapter({
  modelPath, licenseId,
  maxModelBytes = DEFAULT_MAX_MODEL_BYTES,
  maxDecodedElements = DEFAULT_MAX_DECODED_ELEMENTS,
  maxContextTokens = 4096,
  maxGenerationTokens = 1024,
  defaultOutputTokens = 512
} = {}) {
  if (typeof modelPath !== "string" || !modelPath.trim() ||
      typeof licenseId !== "string" || !licenseId.trim() ||
      !Number.isSafeInteger(maxModelBytes) || maxModelBytes < 1024 ||
      !Number.isSafeInteger(maxDecodedElements) || maxDecodedElements < 1) {
    throw new TypeError("An explicit local GGUF path, license identifier, and valid resource limits are required.");
  }
  const absolutePath = path.resolve(modelPath);
  if (path.extname(absolutePath).toLowerCase() !== ".gguf") {
    throw new TypeError("The selected local model must use the .gguf file extension.");
  }
  const initialStat = await lstat(absolutePath);
  if (!initialStat.isFile() || initialStat.isSymbolicLink() || initialStat.size < 24 ||
      initialStat.size > maxModelBytes) {
    throw new RangeError("The selected GGUF must be a regular, non-symlink file within the configured size limit.");
  }
  const initialBuffer = await readFile(absolutePath);
  if (initialBuffer.byteLength > maxModelBytes) throw new RangeError("The selected GGUF exceeds the configured size limit.");
  const initialBytes = new Uint8Array(initialBuffer.buffer, initialBuffer.byteOffset, initialBuffer.byteLength);
  const weightsSha256 = sha256(initialBytes);
  const inspected = inspectGGUFModel({
    bytes: initialBytes, actualSha256: weightsSha256,
    expectedSha256: weightsSha256, maxFileBytes: maxModelBytes
  });
  if (!["llama", "mistral"].includes(inspected.architecture) || !inspected.modelConfig ||
      !inspected.tokenizer || inspected.tokenizer.model !== "llama") {
    throw new TypeError("The selected GGUF does not contain a supported Llama-family model and SentencePiece tokenizer.");
  }
  const manifest = Object.freeze({
    modelId: "gguf-" + weightsSha256.slice(0, 16),
    displayName: inspected.name || path.basename(absolutePath),
    architecture: inspected.architecture,
    tokenizerId: inspected.tokenizer.model,
    licenseId: licenseId.trim(),
    weightsSha256,
    contextLength: inspected.modelConfig.contextLength,
    vocabSize: inspected.modelConfig.vocabSize,
    stopTokenIds: Number.isInteger(inspected.tokenizer.specialTokenIds.eos)
      ? [inspected.tokenizer.specialTokenIds.eos] : []
  });
  const engine = createOwnedGGUFLlamaEngine({
    readModel: async ({ signal } = {}) => {
      abortIfNeeded(signal);
      const current = await lstat(absolutePath);
      if (!current.isFile() || current.isSymbolicLink() ||
          current.size !== initialStat.size || current.size > maxModelBytes) {
        throw new Error("The local GGUF file changed after its manifest was verified.");
      }
      const buffer = await readFile(absolutePath, signal ? { signal } : undefined);
      if (buffer.byteLength > maxModelBytes) throw new RangeError("The local GGUF exceeds its size limit.");
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    },
    hashBytes: async (bytes, { signal } = {}) => {
      abortIfNeeded(signal);
      return sha256(bytes);
    },
    manifest, maxModelBytes, maxDecodedElements, maxContextTokens, maxGenerationTokens
  });
  return createOwnedGGUFModelAdapter({
    engine, manifest, maxGenerationTokens, defaultOutputTokens,
    checkFileAvailability: async () => {
      try {
        const current = await lstat(absolutePath);
        const available = current.isFile() && !current.isSymbolicLink() &&
          current.size === initialStat.size && current.mtimeMs === initialStat.mtimeMs;
        return available ? { available: true } : {
          available: false, reason: "The selected GGUF file changed or is no longer available."
        };
      } catch {
        return { available: false, reason: "The selected GGUF file is no longer available." };
      }
    }
  });
}
