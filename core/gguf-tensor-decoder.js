import { createTensor } from "./tensor-ops.js";

const MAX_DECODE_ELEMENTS = 64 * 1024 * 1024;
const TYPE_BYTES = new Map([[0, 4], [1, 2]]);

function elementCount(shape) {
  if (!Array.isArray(shape) || shape.length < 1 || shape.length > 4 ||
      shape.some(size => !Number.isSafeInteger(size) || size < 1)) {
    throw new TypeError("GGUF tensor shape must contain one to four positive dimensions.");
  }
  const count = shape.reduce((total, size) => total * size, 1);
  if (!Number.isSafeInteger(count) || count > MAX_DECODE_ELEMENTS) {
    throw new RangeError("GGUF tensor exceeds the configured decode limit.");
  }
  return count;
}

function halfToFloat(bits) {
  const sign = (bits & 0x8000) ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * (fraction === 0 ? 0 : Math.pow(2, -14) * (fraction / 1024));
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : NaN;
  return sign * Math.pow(2, exponent - 15) * (1 + fraction / 1024);
}


function decodeQ4K(view, start, count) {
  const output = new Float32Array(count);
  for (let block = 0; block < count / 256; block += 1) {
    const base = start + block * 144;
    const d = halfToFloat(view.getUint16(base, true));
    const dmin = halfToFloat(view.getUint16(base + 2, true));
    if (!Number.isFinite(d) || !Number.isFinite(dmin)) throw new TypeError("Q4_K block scales must be finite.");
    const scales = Array.from({ length: 12 }, (_, index) => view.getUint8(base + 4 + index));
    const scaleAndMinimum = index => index < 4
      ? [scales[index] & 0x3f, scales[index + 4] & 0x3f]
      : [(scales[index + 4] & 0x0f) | ((scales[index - 4] >> 6) << 4),
         (scales[index + 4] >> 4) | ((scales[index] >> 6) << 4)];
    const quantStart = base + 16, outputStart = block * 256;
    for (let group = 0; group < 4; group += 1) {
      const [scale0, minimum0] = scaleAndMinimum(group * 2);
      const [scale1, minimum1] = scaleAndMinimum(group * 2 + 1);
      for (let index = 0; index < 32; index += 1) {
        const packed = view.getUint8(quantStart + group * 32 + index);
        output[outputStart + group * 64 + index] = d * scale0 * (packed & 0x0f) - dmin * minimum0;
        output[outputStart + group * 64 + index + 32] = d * scale1 * (packed >> 4) - dmin * minimum1;
      }
    }
  }
  for (const value of output) if (!Number.isFinite(value)) throw new TypeError("Decoded Q4_K tensor contains a non-finite value.");
  return output;
}

function decodeQ5K(view, start, count) {
  const output = new Float32Array(count);
  for (let block = 0; block < count / 256; block += 1) {
    const base = start + block * 176;
    const d = halfToFloat(view.getUint16(base, true));
    const dmin = halfToFloat(view.getUint16(base + 2, true));
    if (!Number.isFinite(d) || !Number.isFinite(dmin)) throw new TypeError("Q5_K block scales must be finite.");
    const scales = Array.from({ length: 12 }, (_, index) => view.getUint8(base + 4 + index));
    const scaleAndMinimum = index => index < 4
      ? [scales[index] & 0x3f, scales[index + 4] & 0x3f]
      : [(scales[index + 4] & 0x0f) | ((scales[index - 4] >> 6) << 4),
         (scales[index + 4] >> 4) | ((scales[index] >> 6) << 4)];
    const highBitsStart = base + 16, quantStart = base + 48, outputStart = block * 256;
    for (let group = 0; group < 4; group += 1) {
      const [scale0, minimum0] = scaleAndMinimum(group * 2);
      const [scale1, minimum1] = scaleAndMinimum(group * 2 + 1);
      const highMask0 = 1 << (group * 2), highMask1 = 1 << (group * 2 + 1);
      for (let index = 0; index < 32; index += 1) {
        const highBits = view.getUint8(highBitsStart + index);
        const packed = view.getUint8(quantStart + group * 32 + index);
        const low = (packed & 0x0f) | ((highBits & highMask0) === 0 ? 0 : 16);
        const high = (packed >> 4) | ((highBits & highMask1) === 0 ? 0 : 16);
        output[outputStart + group * 64 + index] = d * scale0 * low - dmin * minimum0;
        output[outputStart + group * 64 + index + 32] = d * scale1 * high - dmin * minimum1;
      }
    }
  }
  for (const value of output) if (!Number.isFinite(value)) throw new TypeError("Decoded Q5_K tensor contains a non-finite value.");
  return output;
}


function decodeQ4_1(view, start, count) {
  const output = new Float32Array(count);
  for (let block = 0; block < count / 32; block += 1) {
    const base = start + block * 20;
    const d = halfToFloat(view.getUint16(base, true));
    const minimum = halfToFloat(view.getUint16(base + 2, true));
    if (!Number.isFinite(d) || !Number.isFinite(minimum)) throw new TypeError("Q4_1 block parameters must be finite.");
    for (let pair = 0; pair < 16; pair += 1) {
      const packed = view.getUint8(base + 4 + pair);
      output[block * 32 + pair] = d * (packed & 0x0f) + minimum;
      output[block * 32 + pair + 16] = d * (packed >> 4) + minimum;
    }
  }
  for (const value of output) if (!Number.isFinite(value)) throw new TypeError("Decoded Q4_1 tensor contains a non-finite value.");
  return output;
}

function decodeQ5_0(view, start, count) {
  const output = new Float32Array(count);
  for (let block = 0; block < count / 32; block += 1) {
    const base = start + block * 22;
    const d = halfToFloat(view.getUint16(base, true));
    if (!Number.isFinite(d)) throw new TypeError("Q5_0 block scale must be finite.");
    for (let pair = 0; pair < 16; pair += 1) {
      const packed = view.getUint8(base + 6 + pair);
      const lowHigh = view.getUint8(base + 2 + Math.floor(pair / 8));
      const highLow = view.getUint8(base + 2 + Math.floor((pair + 16) / 8));
      const low = (packed & 0x0f) | (((lowHigh >> (pair % 8)) & 1) << 4);
      const high = (packed >> 4) | (((highLow >> ((pair + 16) % 8)) & 1) << 4);
      output[block * 32 + pair] = d * (low - 16);
      output[block * 32 + pair + 16] = d * (high - 16);
    }
  }
  for (const value of output) if (!Number.isFinite(value)) throw new TypeError("Decoded Q5_0 tensor contains a non-finite value.");
  return output;
}

function decodeQ5_1(view, start, count) {
  const output = new Float32Array(count);
  for (let block = 0; block < count / 32; block += 1) {
    const base = start + block * 24;
    const d = halfToFloat(view.getUint16(base, true));
    const minimum = halfToFloat(view.getUint16(base + 2, true));
    if (!Number.isFinite(d) || !Number.isFinite(minimum)) throw new TypeError("Q5_1 block parameters must be finite.");
    for (let pair = 0; pair < 16; pair += 1) {
      const packed = view.getUint8(base + 8 + pair);
      const lowHigh = view.getUint8(base + 4 + Math.floor(pair / 8));
      const highLow = view.getUint8(base + 4 + Math.floor((pair + 16) / 8));
      const low = (packed & 0x0f) | (((lowHigh >> (pair % 8)) & 1) << 4);
      const high = (packed >> 4) | (((highLow >> ((pair + 16) % 8)) & 1) << 4);
      output[block * 32 + pair] = d * low + minimum;
      output[block * 32 + pair + 16] = d * high + minimum;
    }
  }
  for (const value of output) if (!Number.isFinite(value)) throw new TypeError("Decoded Q5_1 tensor contains a non-finite value.");
  return output;
}

function decodeQ8_0(view, start, count) {
  const output = new Float32Array(count);
  for (let block = 0; block < count / 32; block += 1) {
    const base = start + block * 34;
    const d = halfToFloat(view.getUint16(base, true));
    if (!Number.isFinite(d)) throw new TypeError("Q8_0 block scale must be finite.");
    for (let index = 0; index < 32; index += 1) {
      output[block * 32 + index] = d * view.getInt8(base + 2 + index);
    }
  }
  for (const value of output) if (!Number.isFinite(value)) throw new TypeError("Decoded Q8_0 tensor contains a non-finite value.");
  return output;
}

function tensorByteLength(type, count) {
  const blockBytes = new Map([[2, 18], [3, 20], [6, 22], [7, 24], [8, 34]]);
  if (blockBytes.has(type)) {
    if (count % 32 !== 0) throw new RangeError("Q4_0/Q4_1/Q5_0/Q5_1/Q8_0 tensors must contain complete 32-value blocks.");
    return (count / 32) * blockBytes.get(type);
  }
  if (type === 12 || type === 13) {
    if (count % 256 !== 0) throw new RangeError("Q4_K and Q5_K tensors must contain complete 256-value blocks.");
    return (count / 256) * (type === 12 ? 144 : 176);
  }
  const width = TYPE_BYTES.get(type);
  if (!width) throw new TypeError(`GGUF tensor type ${type} is not supported by the first-party decoder.`);
  return count * width;
}

/**
 * Decode one indexed GGUF tensor into a bounded Float32 tensor.
 * Supported GGML types: F32 (0), F16 (1), Q4_0 (2), Q4_1 (3), Q5_0 (6), Q5_1 (7), Q8_0 (8), Q4_K (12), and Q5_K (13).
 * Returned shape preserves GGUF's native dimension order.
 */
export function decodeGGUFTensor({ bytes, index, tensorName } = {}) {
  if (!(bytes instanceof Uint8Array) || !index || index.format !== "gguf" ||
      !Number.isSafeInteger(index.dataStart) || index.dataStart < 0 ||
      index.dataStart > bytes.byteLength || index.fileBytes !== bytes.byteLength ||
      typeof tensorName !== "string" || !Array.isArray(index.tensors)) {
    throw new TypeError("A matching validated GGUF index, byte buffer, and tensor name are required.");
  }
  const position = index.tensors.findIndex(tensor => tensor?.name === tensorName);
  if (position < 0) throw new RangeError(`GGUF tensor not found: ${tensorName}`);
  const descriptor = index.tensors[position];
  const count = elementCount(descriptor.shape);
  if (!Number.isSafeInteger(descriptor.offset) || descriptor.offset < 0) {
    throw new RangeError("GGUF tensor offset is invalid.");
  }
  const byteLength = tensorByteLength(descriptor.ggmlType, count);
  const start = index.dataStart + descriptor.offset;
  const end = start + byteLength;
  const next = index.tensors[position + 1];
  if (next && (!Number.isSafeInteger(next.offset) || next.offset <= descriptor.offset)) {
    throw new RangeError("The next GGUF tensor offset is invalid.");
  }
  const nextStart = next ? index.dataStart + next.offset : bytes.byteLength;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      !Number.isSafeInteger(nextStart) || end > bytes.byteLength || end > nextStart) {
    throw new RangeError("GGUF tensor payload is truncated or overlaps the next tensor.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const output = new Float32Array(count);
  if (descriptor.ggmlType === 0) {
    for (let i = 0; i < count; i += 1) output[i] = view.getFloat32(start + i * 4, true);
  } else if (descriptor.ggmlType === 1) {
    for (let i = 0; i < count; i += 1) output[i] = halfToFloat(view.getUint16(start + i * 2, true));
  } else if (descriptor.ggmlType === 2) {
    const blocks = count / 32;
    for (let block = 0; block < blocks; block += 1) {
      const blockStart = start + block * 18;
      const scale = halfToFloat(view.getUint16(blockStart, true));
      if (!Number.isFinite(scale)) throw new TypeError("Q4_0 block scale must be finite.");
      for (let pair = 0; pair < 16; pair += 1) {
        const packed = view.getUint8(blockStart + 2 + pair);
        output[block * 32 + pair] = ((packed & 0x0f) - 8) * scale;
        output[block * 32 + pair + 16] = ((packed >>> 4) - 8) * scale;
      }
    }
  } else if (descriptor.ggmlType === 3) {
    return createTensor(decodeQ4_1(view, start, count), descriptor.shape, { copy: false });
  } else if (descriptor.ggmlType === 6) {
    return createTensor(decodeQ5_0(view, start, count), descriptor.shape, { copy: false });
  } else if (descriptor.ggmlType === 7) {
    return createTensor(decodeQ5_1(view, start, count), descriptor.shape, { copy: false });
  } else if (descriptor.ggmlType === 8) {
    return createTensor(decodeQ8_0(view, start, count), descriptor.shape, { copy: false });
  } else if (descriptor.ggmlType === 12) {
    return createTensor(decodeQ4K(view, start, count), descriptor.shape, { copy: false });
  } else if (descriptor.ggmlType === 13) {
    return createTensor(decodeQ5K(view, start, count), descriptor.shape, { copy: false });
  }

  for (let i = 0; i < output.length; i += 1) {
    if (!Number.isFinite(output[i])) throw new TypeError("Decoded GGUF tensor contains a non-finite value.");
  }
  return createTensor(output, descriptor.shape, { copy: false });
}
