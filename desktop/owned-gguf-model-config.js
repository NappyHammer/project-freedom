import path from "node:path";

const DEFAULTS = Object.freeze({
  maxModelBytes: 512 * 1024 * 1024,
  maxDecodedElements: 32 * 1024 * 1024,
  maxContextTokens: 4096,
  maxGenerationTokens: 1024,
  defaultOutputTokens: 512
});

const LIMITS = Object.freeze({
  maxModelBytes: [1024, 2 * 1024 * 1024 * 1024],
  maxDecodedElements: [1, 128 * 1024 * 1024],
  maxContextTokens: [16, 32768],
  maxGenerationTokens: [1, 4096],
  defaultOutputTokens: [1, 4096]
});

function readBoundedInteger(environment, name) {
  const raw = environment[`FREEDOM_GGUF_${name.replace(/[A-Z]/g, letter => "_" + letter).toUpperCase()}`];
  if (raw === undefined || raw === "") return DEFAULTS[name];
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new TypeError(`FREEDOM_GGUF_${name.replace(/[A-Z]/g, letter => "_" + letter).toUpperCase()} must be a positive integer.`);
  }
  const value = Number(raw);
  const [minimum, maximum] = LIMITS[name];
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`FREEDOM_GGUF_${name.replace(/[A-Z]/g, letter => "_" + letter).toUpperCase()} is outside its permitted range.`);
  }
  return value;
}

/** Read and validate the explicitly user-selected local GGUF configuration. */
export function readOwnedGGUFModelConfiguration(environment = process.env) {
  if (!environment || typeof environment !== "object" || Array.isArray(environment)) {
    throw new TypeError("A process environment object is required.");
  }
  const modelPath = typeof environment.FREEDOM_GGUF_MODEL_PATH === "string"
    ? environment.FREEDOM_GGUF_MODEL_PATH.trim() : "";
  const licenseId = typeof environment.FREEDOM_GGUF_LICENSE_ID === "string"
    ? environment.FREEDOM_GGUF_LICENSE_ID.trim() : "";
  const limitNames = Object.keys(LIMITS).map(name =>
    `FREEDOM_GGUF_${name.replace(/[A-Z]/g, letter => "_" + letter).toUpperCase()}`
  );
  const hasLimit = limitNames.some(name => environment[name] !== undefined && environment[name] !== "");
  if (!modelPath && !licenseId) {
    if (hasLimit) throw new TypeError("GGUF resource limits require an explicitly selected model path and license identifier.");
    return null;
  }
  if (!modelPath || !licenseId) {
    throw new TypeError("FREEDOM_GGUF_MODEL_PATH and FREEDOM_GGUF_LICENSE_ID must be configured together.");
  }
  if (!path.isAbsolute(modelPath) || [...modelPath].some(character => character.charCodeAt(0) < 32)) {
    throw new TypeError("FREEDOM_GGUF_MODEL_PATH must be an absolute local file path.");
  }
  if (licenseId.length > 256 || /[\r\n\0]/.test(licenseId)) {
    throw new TypeError("FREEDOM_GGUF_LICENSE_ID must be a short, single-line license record.");
  }
  const values = Object.fromEntries(Object.keys(DEFAULTS).map(name => [name, readBoundedInteger(environment, name)]));
  if (values.defaultOutputTokens > values.maxGenerationTokens) {
    throw new RangeError("FREEDOM_GGUF_DEFAULT_OUTPUT_TOKENS cannot exceed FREEDOM_GGUF_MAX_GENERATION_TOKENS.");
  }
  return Object.freeze({ modelPath, licenseId, ...values });
}
