import test from "node:test";
import assert from "node:assert/strict";
import { decodeGGUFTensor } from "../core/gguf-tensor-decoder.js";

function fixture(type, shape, payload) {
  const dataStart = 64;
  const bytes = new Uint8Array(dataStart + payload.length);
  bytes.set(payload, dataStart);
  const index = {
    format: "gguf",
    dataStart,
    fileBytes: bytes.byteLength,
    tensors: [{ name: "weight", shape, ggmlType: type, offset: 0 }]
  };
  return { bytes, index };
}

test("decodes GGUF F32 tensor payloads", () => {
  const payload = new Uint8Array(8);
  const view = new DataView(payload.buffer);
  view.setFloat32(0, 1.25, true);
  view.setFloat32(4, -2.5, true);
  const { bytes, index } = fixture(0, [2], payload);
  const tensor = decodeGGUFTensor({ bytes, index, tensorName: "weight" });
  assert.deepEqual(tensor.shape, [2]);
  assert.deepEqual([...tensor.data], [1.25, -2.5]);
});

test("decodes GGUF F16 values including subnormals", () => {
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x3c00, true);
  view.setUint16(2, 0x0001, true);
  const { bytes, index } = fixture(1, [2], payload);
  const values = decodeGGUFTensor({ bytes, index, tensorName: "weight" }).data;
  assert.equal(values[0], 1);
  assert.ok(values[1] > 0 && values[1] < 0.000001);
});

test("decodes Q4_0 block scale and signed nibbles", () => {
  const payload = new Uint8Array(18);
  new DataView(payload.buffer).setUint16(0, 0x3c00, true);
  payload.fill(0x98, 2);
  const { bytes, index } = fixture(2, [32], payload);
  const values = decodeGGUFTensor({ bytes, index, tensorName: "weight" }).data;
  assert.deepEqual([...values.slice(0, 16)], new Array(16).fill(0));
  assert.deepEqual([...values.slice(16)], new Array(16).fill(1));
});

test("rejects unknown tensors, unsupported types, and incomplete quantized blocks", () => {
  const { bytes, index } = fixture(0, [1], new Uint8Array(4));
  assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "missing" }), /not found/);
  index.tensors[0].ggmlType = 99;
  assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "weight" }), /not supported/);
  index.tensors[0].ggmlType = 2;
  index.tensors[0].shape = [31];
  assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "weight" }), /complete 32-value/);
});

test("rejects truncated and overlapping tensor payloads", () => {
  const { bytes, index } = fixture(0, [2], new Uint8Array(8));
  const truncated = bytes.subarray(0, bytes.length - 1);
  assert.throws(() => decodeGGUFTensor({
    bytes: truncated,
    index: { ...index, fileBytes: truncated.length },
    tensorName: "weight"
  }), /truncated|overlaps/);
  index.tensors.push({ name: "next", shape: [1], ggmlType: 0, offset: 4 });
  assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "weight" }), /overlaps/);
});

test("requires the index to describe the exact supplied byte buffer", () => {
  const { bytes, index } = fixture(0, [1], new Uint8Array(4));
  assert.throws(() => decodeGGUFTensor({
    bytes,
    index: { ...index, fileBytes: bytes.length + 1 },
    tensorName: "weight"
  }), /validated GGUF index/);
});
