const SPACE_MARKER = "▁";
const BYTE_TOKEN = /^<0x([0-9a-f]{2})>$/i;
const NORMAL = 1;
const USER_DEFINED = 4;
const BYTE = 6;

function validateModel(model) {
  const tokenizer = model?.tokenizer;
  if (model?.format !== "gguf" || tokenizer?.model !== "llama" ||
      !Array.isArray(tokenizer.tokens) || tokenizer.tokens.length < 2) {
    throw new TypeError("A GGUF model with the supported llama SentencePiece vocabulary is required.");
  }
  if (!Array.isArray(tokenizer.scores) || tokenizer.scores.length !== tokenizer.tokens.length ||
      !Array.isArray(tokenizer.tokenTypes) || tokenizer.tokenTypes.length !== tokenizer.tokens.length ||
      tokenizer.tokens.some(token => typeof token !== "string") ||
      tokenizer.scores.some(score => !Number.isFinite(score)) ||
      tokenizer.tokenTypes.some(type => !Number.isInteger(type) || type < 0 || type > BYTE)) {
    throw new TypeError("SentencePiece vocabulary metadata is invalid.");
  }
  const ids = tokenizer.specialTokenIds ?? {};
  for (const id of Object.values(ids)) {
    if (!Number.isInteger(id) || id < 0 || id >= tokenizer.tokens.length) {
      throw new TypeError("SentencePiece special-token ID is invalid.");
    }
  }
  return tokenizer;
}

function insert(root, piece, tokenId) {
  let node = root;
  for (const character of Array.from(piece)) {
    if (!node.children.has(character)) node.children.set(character, { children: new Map() });
    node = node.children.get(character);
  }
  if (node.tokenId === undefined || tokenId < node.tokenId) node.tokenId = tokenId;
}

function normalizeInput(text) {
  const normalized = text.replace(/\r\n?/gu, "\n").trim().replace(/\s+/gu, " ");
  return SPACE_MARKER + normalized.replace(/ /gu, SPACE_MARKER);
}

/**
 * Freedom-owned SentencePiece unigram tokenizer for GGUF llama vocabularies.
 * It has no external tokenizer/runtime dependency. Other tokenizer families
 * deliberately fail closed until their own implementations are added.
 */
export function createOwnedSentencePieceTokenizer({ model } = {}) {
  const metadata = validateModel(model);
  const root = { children: new Map() };
  const byteIds = new Map();
  const tokens = metadata.tokens;
  const scores = metadata.scores;
  const tokenTypes = metadata.tokenTypes;
  const special = metadata.specialTokenIds ?? {};

  for (let id = 0; id < tokens.length; id += 1) {
    const type = tokenTypes[id];
    if (type === BYTE) {
      const match = BYTE_TOKEN.exec(tokens[id]);
      if (match) byteIds.set(Number.parseInt(match[1], 16), id);
      continue;
    }
    if (type === NORMAL || type === USER_DEFINED) {
      if (tokens[id].length > 0) insert(root, tokens[id], id);
    }
  }

  const unknownId = special.unknown;
  const fallbackScore = -1000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8");

  async function encode(text) {
    if (typeof text !== "string" || !text.trim()) {
      throw new TypeError("SentencePiece input must be non-empty text.");
    }
    const input = normalizeInput(text);
    const characters = Array.from(input);
    const best = new Array(characters.length + 1).fill(null);
    best[0] = { score: 0, previous: null, ids: null };

    function update(end, score, previous, ids) {
      const current = best[end];
      if (!current || score > current.score ||
          (score === current.score && ids[0] < (current.ids?.[0] ?? Number.MAX_SAFE_INTEGER))) {
        best[end] = { score, previous, ids };
      }
    }

    for (let position = 0; position < characters.length; position += 1) {
      const state = best[position];
      if (!state) continue;
      let node = root;
      let matches = 0;
      for (let end = position; end < characters.length; end += 1) {
        node = node.children.get(characters[end]);
        if (!node) break;
        if (node.tokenId !== undefined) {
          matches += 1;
          update(end + 1, state.score + scores[node.tokenId], position, [node.tokenId]);
        }
      }
      // SentencePiece unigram segmentation must consider fallback as a
      // competing path even when ordinary vocabulary pieces also match.
      // Otherwise a very low-scoring piece can incorrectly hide a better
      // unknown/byte-fallback segmentation.
      const bytes = encoder.encode(characters[position]);
      if (bytes.every(byte => byteIds.has(byte))) {
        const ids = Array.from(bytes, byte => byteIds.get(byte));
        update(position + 1, state.score + fallbackScore * ids.length, position, ids);
      } else if (Number.isInteger(unknownId)) {
        update(position + 1, state.score + fallbackScore, position, [unknownId]);
      } else if (matches === 0) {
        throw new Error("Input contains a character not represented by this tokenizer vocabulary.");
      }
    }

    if (!best[characters.length]) {
      throw new Error("SentencePiece could not segment the supplied text.");
    }
    const output = [];
    let cursor = characters.length;
    while (cursor > 0) {
      const state = best[cursor];
      output.unshift(...state.ids);
      cursor = state.previous;
    }
    if (metadata.addBosToken && Number.isInteger(special.bos)) output.unshift(special.bos);
    return output;
  }

  async function decode(tokenIds) {
    if (!Array.isArray(tokenIds) || tokenIds.some(id =>
      !Number.isInteger(id) || id < 0 || id >= tokens.length)) {
      throw new TypeError("SentencePiece decode requires valid token IDs.");
    }
    let output = "";
    let byteBuffer = [];
    const flushBytes = () => {
      if (byteBuffer.length) {
        output += decoder.decode(Uint8Array.from(byteBuffer));
        byteBuffer = [];
      }
    };
    for (const id of tokenIds) {
      const type = tokenTypes[id];
      if (type === BYTE) {
        const match = BYTE_TOKEN.exec(tokens[id]);
        if (match) byteBuffer.push(Number.parseInt(match[1], 16));
        continue;
      }
      flushBytes();
      if (id === special.bos || id === special.eos || type === 3 || type === 5) continue;
      if (type === 2) { output += "�"; continue; }
      output += tokens[id].replace(/▁/gu, " ");
    }
    flushBytes();
    // Byte-fallback pieces decode to their original UTF-8 spelling, including
    // SentencePiece's U+2581 whitespace marker; normalize it like normal pieces.
    output = output.replace(/▁/gu, " ");
    return output.startsWith(" ") ? output.slice(1) : output;
  }

  return Object.freeze({
    owner: "project-freedom",
    family: "sentencepiece-unigram",
    modelId: model.name ?? "gguf-llama",
    vocabularySize: tokens.length,
    encode,
    decode
  });
}
