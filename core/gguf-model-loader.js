const GGUF_MAGIC = 0x46554747;
const MAX_FILE_BYTES = 64 * 1024 * 1024 * 1024;
const MAX_METADATA_ENTRIES = 100_000;
const MAX_TENSORS = 100_000;
const MAX_STRING_BYTES = 1024 * 1024;
const MAX_DIMENSIONS = 8;
const SCALAR_SIZES = new Map([
  [0, 1], [1, 1], [2, 2], [3, 2], [4, 4], [5, 4],
  [6, 4], [7, 1], [10, 8], [11, 8], [12, 8]
]);

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = 0;
    this.decoder = new TextDecoder("utf-8", { fatal: true });
  }
  require(size) {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.bytes.byteLength - this.offset) {
      throw new RangeError("GGUF structure exceeds the available file bytes.");
    }
  }
  u32() { this.require(4); const n = this.view.getUint32(this.offset, true); this.offset += 4; return n; }
  u64() {
    this.require(8);
    const n = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("GGUF integer exceeds the safe implementation limit.");
    return Number(n);
  }
  string() {
    const length = this.u64();
    if (length > MAX_STRING_BYTES) throw new RangeError("GGUF string exceeds the configured size limit.");
    this.require(length);
    const value = this.decoder.decode(this.bytes.subarray(this.offset, this.offset + length));
    this.offset += length;
    return value;
  }
  skip(size) { this.require(size); this.offset += size; }
  scalar(type) {
    const size = SCALAR_SIZES.get(type);
    if (size === undefined) throw new TypeError("GGUF contains an unsupported metadata scalar type.");
    this.require(size);
    let value;
    switch (type) {
      case 0: value = this.view.getUint8(this.offset); break;
      case 1: value = this.view.getInt8(this.offset); break;
      case 2: value = this.view.getUint16(this.offset, true); break;
      case 3: value = this.view.getInt16(this.offset, true); break;
      case 4: value = this.view.getUint32(this.offset, true); break;
      case 5: value = this.view.getInt32(this.offset, true); break;
      case 6: value = this.view.getFloat32(this.offset, true); break;
      case 7: value = this.view.getUint8(this.offset); if (value > 1) throw new TypeError("GGUF boolean metadata is invalid."); value = value === 1; break;
      case 10: value = this.u64(); return value;
      case 11: value = this.view.getBigInt64(this.offset, true); this.offset += 8; if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) throw new RangeError("GGUF signed integer exceeds safe range."); return Number(value);
      case 12: value = this.view.getFloat64(this.offset, true); break;
    }
    this.offset += size;
    if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("GGUF numeric metadata must be finite.");
    return value;
  }
  value(type) {
    if (type === 8) return this.string();
    if (type !== 9) return this.scalar(type);
    const elementType = this.u32();
    const count = this.u64();
    if (count > 1_000_000) throw new RangeError("GGUF tokenizer metadata array exceeds the configured element limit.");
    if (elementType === 8) {
      const values = [];
      for (let i = 0; i < count; i += 1) values.push(this.string());
      return values;
    }
    if (elementType === 9 || !SCALAR_SIZES.has(elementType)) {
      throw new TypeError("GGUF metadata array uses an unsupported element type.");
    }
    const values = [];
    for (let i = 0; i < count; i += 1) values.push(this.scalar(elementType));
    return values;
  }
  skipValue(type) {
    if (type === 8) { this.string(); return; }
    if (type !== 9) { this.scalar(type); return; }
    const elementType = this.u32();
    const count = this.u64();
    if (count > 10_000_000) throw new RangeError("GGUF metadata array exceeds the configured element limit.");
    if (elementType === 8) {
      for (let i = 0; i < count; i += 1) this.string();
      return;
    }
    if (elementType === 9 || !SCALAR_SIZES.has(elementType)) {
      throw new TypeError("GGUF metadata array uses an unsupported element type.");
    }
    const bytes = count * SCALAR_SIZES.get(elementType);
    if (!Number.isSafeInteger(bytes)) throw new RangeError("GGUF metadata array size is invalid.");
    this.skip(bytes);
  }
}

function align(value, alignment) {
  const result = Math.ceil(value / alignment) * alignment;
  if (!Number.isSafeInteger(result)) throw new RangeError("GGUF alignment overflow.");
  return result;
}

/**
 * Parse and validate the GGUF v3 container index without decoding tensor data.
 * The caller must supply a SHA-256 digest computed over the exact local file
 * bytes by a trusted first-party file/hash adapter.
 */
export function inspectGGUFModel({
  bytes,
  actualSha256,
  expectedSha256,
  maxFileBytes = MAX_FILE_BYTES
} = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 24 ||
      bytes.byteLength > maxFileBytes || bytes.byteLength > MAX_FILE_BYTES) {
    throw new TypeError("A bounded GGUF byte buffer is required.");
  }
  if (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(expectedSha256) ||
      typeof actualSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(actualSha256) ||
      actualSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error("GGUF model SHA-256 verification failed.");
  }

  const reader = new Reader(bytes);
  if (reader.u32() !== GGUF_MAGIC) throw new TypeError("Model file is not GGUF.");
  const version = reader.u32();
  if (version !== 3) throw new TypeError("Only GGUF version 3 is supported by this loader.");
  const tensorCount = reader.u64();
  const metadataCount = reader.u64();
  if (tensorCount < 1 || tensorCount > MAX_TENSORS ||
      metadataCount > MAX_METADATA_ENTRIES) {
    throw new RangeError("GGUF tensor or metadata count exceeds configured limits.");
  }

  const metadata = Object.create(null);
  const selected = new Set([
    "general.architecture", "general.name", "general.alignment",
    "tokenizer.ggml.model", "tokenizer.ggml.tokens",
    "tokenizer.ggml.scores", "tokenizer.ggml.token_type",
    "tokenizer.ggml.unknown_token_id", "tokenizer.ggml.bos_token_id",
    "tokenizer.ggml.eos_token_id", "tokenizer.ggml.add_bos_token",
    "tokenizer.ggml.add_eos_token",
    "llama.block_count", "llama.context_length", "llama.embedding_length",
    "llama.feed_forward_length", "llama.attention.head_count",
    "llama.attention.head_count_kv", "llama.rope.freq_base",
    "llama.attention.sliding_window",
    "mistral.block_count", "mistral.context_length", "mistral.embedding_length",
    "mistral.feed_forward_length", "mistral.attention.head_count",
    "mistral.attention.head_count_kv", "mistral.rope.freq_base",
    "mistral.attention.sliding_window"
  ]);
  for (let i = 0; i < metadataCount; i += 1) {
    const key = reader.string();
    const type = reader.u32();
    if (selected.has(key)) {
      if (Object.hasOwn(metadata, key)) throw new TypeError("GGUF contains duplicate required metadata keys.");
      metadata[key] = reader.value(type);
    } else {
      reader.skipValue(type);
    }
  }

  const architecture = metadata["general.architecture"];
  if (typeof architecture !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(architecture)) {
    throw new TypeError("GGUF must declare a valid general.architecture value.");
  }
  const vocab = metadata["tokenizer.ggml.tokens"];
  const scores = metadata["tokenizer.ggml.scores"];
  const tokenTypes = metadata["tokenizer.ggml.token_type"];
  if (vocab !== undefined && (!Array.isArray(vocab) || vocab.length < 2 ||
      vocab.some(token => typeof token !== "string"))) {
    throw new TypeError("GGUF tokenizer vocabulary must be an array of at least two strings.");
  }
  if (scores !== undefined && (!Array.isArray(scores) || scores.length !== vocab?.length ||
      scores.some(score => typeof score !== "number" || !Number.isFinite(score)))) {
    throw new TypeError("GGUF tokenizer scores must be finite and match the vocabulary length.");
  }
  if (tokenTypes !== undefined && (!Array.isArray(tokenTypes) || tokenTypes.length !== vocab?.length ||
      tokenTypes.some(type => !Number.isInteger(type) || type < 0 || type > 6))) {
    throw new TypeError("GGUF tokenizer token types must match the vocabulary length.");
  }
  const specialTokenIds = {};
  for (const [key, output] of [
    ["tokenizer.ggml.unknown_token_id", "unknown"],
    ["tokenizer.ggml.bos_token_id", "bos"],
    ["tokenizer.ggml.eos_token_id", "eos"]
  ]) {
    if (metadata[key] !== undefined) {
      if (!Number.isInteger(metadata[key]) || metadata[key] < 0 ||
          metadata[key] >= (vocab?.length ?? 0)) {
        throw new TypeError("GGUF tokenizer special-token ID is outside the vocabulary.");
      }
      specialTokenIds[output] = metadata[key];
    }
  }
  for (const key of ["tokenizer.ggml.add_bos_token", "tokenizer.ggml.add_eos_token"]) {
    if (metadata[key] !== undefined && typeof metadata[key] !== "boolean") {
      throw new TypeError("GGUF tokenizer add-special-token metadata must be boolean.");
    }
  }
  const alignment = metadata["general.alignment"] ?? 32;
  if (!Number.isInteger(alignment) || alignment < 1 || alignment > 4096 ||
      (alignment & (alignment - 1)) !== 0) {
    throw new TypeError("GGUF tensor alignment must be a power of two no greater than 4096.");
  }

  const tensors = [];
  const names = new Set();
  for (let i = 0; i < tensorCount; i += 1) {
    const name = reader.string();
    const dimensions = reader.u32();
    if (!name || names.has(name) || dimensions < 1 || dimensions > MAX_DIMENSIONS) {
      throw new TypeError("GGUF tensor name or dimensionality is invalid.");
    }
    names.add(name);
    const shape = [];
    for (let d = 0; d < dimensions; d += 1) {
      const size = reader.u64();
      if (size < 1) throw new TypeError("GGUF tensor dimensions must be positive.");
      shape.push(size);
    }
    const ggmlType = reader.u32();
    const offset = reader.u64();
    tensors.push(Object.freeze({ name, shape: Object.freeze(shape), ggmlType, offset }));
  }

  const dataStart = align(reader.offset, alignment);
  if (dataStart > bytes.byteLength) throw new RangeError("GGUF tensor data section is outside the file.");
  let previousOffset = -1;
  for (const tensor of tensors) {
    if (tensor.offset % alignment !== 0 || tensor.offset <= previousOffset ||
        tensor.offset > bytes.byteLength - dataStart) {
      throw new RangeError("GGUF tensor offsets are invalid, unaligned, or outside the file.");
    }
    previousOffset = tensor.offset;
  }

  let modelConfig = null;
  if (architecture === "llama" || architecture === "mistral") {
    const prefix = architecture;
    const required = [
      `${prefix}.block_count`, `${prefix}.context_length`, `${prefix}.embedding_length`,
      `${prefix}.feed_forward_length`, `${prefix}.attention.head_count`,
      `${prefix}.attention.head_count_kv`
    ];
    if (architecture === "mistral") required.push(`${prefix}.attention.sliding_window`);
    const present = required.filter(key => metadata[key] !== undefined);
    if (present.length !== 0 && present.length !== required.length) {
      throw new TypeError(`GGUF ${architecture} architecture metadata is incomplete.`);
    }
    if (present.length === required.length) {
      const [layerCount, contextLength, hiddenSize, intermediateSize,
        attentionHeads, kvHeads] = required.slice(0, 6).map(key => metadata[key]);
      const ropeTheta = metadata[`${prefix}.rope.freq_base`] ?? 10000;
      const slidingWindow = metadata[`${prefix}.attention.sliding_window`] ?? null;
      if (required.slice(0, 6).some(key => !Number.isSafeInteger(metadata[key]) || metadata[key] < 1) ||
          !Number.isInteger(hiddenSize / attentionHeads) ||
          hiddenSize % attentionHeads !== 0 || (hiddenSize / attentionHeads) % 2 !== 0 ||
          attentionHeads % kvHeads !== 0 || !Number.isFinite(ropeTheta) || ropeTheta <= 0 ||
          (slidingWindow !== null && (!Number.isSafeInteger(slidingWindow) ||
            slidingWindow < 1 || slidingWindow > contextLength)) ||
          !Array.isArray(vocab)) {
        throw new TypeError(`GGUF ${architecture} architecture dimensions or vocabulary are invalid.`);
      }
      modelConfig = Object.freeze({
        architecture, layerCount, contextLength, hiddenSize,
        intermediateSize, attentionHeads, kvHeads,
        headDim: hiddenSize / attentionHeads,
        vocabSize: vocab.length,
        ropeTheta,
        slidingWindow
      });
    }
  }

  return Object.freeze({
    format: "gguf",
    version,
    architecture,
    modelConfig,
    name: typeof metadata["general.name"] === "string" ? metadata["general.name"] : null,
    tokenizerModel: typeof metadata["tokenizer.ggml.model"] === "string"
      ? metadata["tokenizer.ggml.model"] : null,
    tokenizer: vocab ? Object.freeze({
      model: metadata["tokenizer.ggml.model"] ?? null,
      tokens: Object.freeze(vocab),
      scores: Object.freeze(scores ?? vocab.map(() => 0)),
      tokenTypes: Object.freeze(tokenTypes ?? vocab.map(() => 1)),
      specialTokenIds: Object.freeze(specialTokenIds),
      addBosToken: metadata["tokenizer.ggml.add_bos_token"] === true,
      addEosToken: metadata["tokenizer.ggml.add_eos_token"] === true
    }) : null,
    alignment,
    tensorCount,
    dataStart,
    fileBytes: bytes.byteLength,
    weightsSha256: actualSha256.toLowerCase(),
    tensors: Object.freeze(tensors)
  });
}
