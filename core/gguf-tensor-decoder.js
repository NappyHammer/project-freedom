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

function tensorByteLength(type, count) {
  if (type === 2) {
    if (count % 32 !== 0) throw new RangeError("Q4_0 tensors must contain complete 32-value blocks.");
    return (count / 32) * 18;
  }
  const width = TYPE_BYTES.get(type);
  if (!width) throw new TypeError(`GGUF tensor type ${type} is not supported by the first-party decoder.`);
  return count * width;
}

/**
 * Decode one indexed GGUF tensor into a bounded Float32 tensor.
 * Supported GGML types: F32 (0), F16 (1), and Q4_0 (2).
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
  const nextStart = next ? index.dataStart + next.offset : bytes.byteLength;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      end > bytes.byteLength || end > nextStart) {
    throw new RangeError("GGUF tensor payload is truncated or overlaps the next tensor.");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const output = new Float32Array(count);
  if (descriptor.ggmlType === 0) {
    for (let i = 0; i < count; i += 1) output[i] = view.getFloat32(start + i * 4, true);
  } else if (descriptor.ggmlType === 1) {
    for (let i = 0; i < count; i += 1) output[i] = halfToFloat(view.getUint16(start + i * 2, true));
  } else {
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
  }

  for (let i = 0; i < output.length; i += 1) {
    if (!Number.isFinite(output[i])) throw new TypeError("Decoded GGUF tensor contains a non-finite value.");
  }
  return createTensor(output, descriptor.shape, { copy: false });
}
