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


test("decodes Q4_K 256-value super-blocks and packed scale/minimum groups", () => {
  const payload = new Uint8Array(144);
  new DataView(payload.buffer).setUint16(0, 0x3c00, true);
  payload.set([1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1], 4);
  payload.fill(0x21, 16);
  const { bytes, index } = fixture(12, [256], payload);
  const values = decodeGGUFTensor({ bytes, index, tensorName: "weight" }).data;
  assert.deepEqual([...values.slice(0, 32)], new Array(32).fill(1));
  assert.deepEqual([...values.slice(32, 64)], new Array(32).fill(2));
  assert.deepEqual([...values.slice(64, 96)], new Array(32).fill(1));
  assert.deepEqual([...values.slice(96, 128)], new Array(32).fill(2));
  assert.equal(values.length, 256);
});

test("decodes Q4_K packed high scale and minimum bits", () => {
  const payload = new Uint8Array(144);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x3c00, true);
  view.setUint16(2, 0x3800, true);
  payload.set([0xc0, 0x40, 0x80, 0x00, 0xc0, 0x40, 0x80, 0x00, 0x31, 0x42, 0x53, 0x64], 4);
  payload.fill(0x21, 16);
  const { bytes, index } = fixture(12, [256], payload);
  const values = decodeGGUFTensor({ bytes, index, tensorName: "weight" }).data;
  assert.deepEqual([...values.slice(128, 160)], new Array(32).fill(23.5));
  assert.deepEqual([...values.slice(160, 192)], new Array(32).fill(26));
  assert.deepEqual([...values.slice(192, 224)], new Array(32).fill(16.5));
  assert.deepEqual([...values.slice(224, 256)], new Array(32).fill(5));
});

test("decodes Q5_K fifth-bit planes across all four quantization groups", () => {
  const payload = new Uint8Array(176);
  new DataView(payload.buffer).setUint16(0, 0x3c00, true);
  payload.set([1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1], 4);
  payload.fill(0x01, 16, 48);
  payload.fill(0x21, 48);
  const { bytes, index } = fixture(13, [256], payload);
  const values = decodeGGUFTensor({ bytes, index, tensorName: "weight" }).data;
  assert.deepEqual([...values.slice(0, 32)], new Array(32).fill(17));
  assert.deepEqual([...values.slice(32, 64)], new Array(32).fill(2));
  assert.deepEqual([...values.slice(64, 96)], new Array(32).fill(1));
  assert.deepEqual([...values.slice(96, 128)], new Array(32).fill(2));
  assert.deepEqual([...values.slice(128, 160)], new Array(32).fill(1));
  assert.deepEqual([...values.slice(160, 192)], new Array(32).fill(2));
  assert.deepEqual([...values.slice(192, 224)], new Array(32).fill(1));
  assert.deepEqual([...values.slice(224, 256)], new Array(32).fill(2));
  assert.equal(values.length, 256);
});

test("decodes every Q5_K fifth-bit lane and packed high scale/minimum groups", () => {
  const payload = new Uint8Array(176);
  const view = new DataView(payload.buffer);
  view.setUint16(0, 0x3c00, true);
  view.setUint16(2, 0x3800, true);
  payload.set([0xc0, 0x40, 0x80, 0x00, 0xc0, 0x40, 0x80, 0x00, 0x31, 0x42, 0x53, 0x64], 4);
  payload.fill(0xff, 16, 48);
  payload.fill(0x21, 48);
  const { bytes, index } = fixture(13, [256], payload);
  const values = decodeGGUFTensor({ bytes, index, tensorName: "weight" }).data;
  const expected = [
    [0, 0], [0, 0], [0, 0], [0, 0],
    [807.5, 856.5], [296, 314], [576.5, 611.5], [65, 69]
  ];
  for (let block = 0; block < expected.length; block += 1) {
    assert.deepEqual([...values.slice(block * 32, (block + 1) * 32)], new Array(32).fill(expected[block][0]));
    assert.deepEqual([...values.slice((block + 4) * 32, (block + 5) * 32)], new Array(32).fill(expected[block][1]));
  }
});

test("rejects incomplete Q4_K and Q5_K super-blocks", () => {
  for (const type of [12, 13]) {
    const { bytes, index } = fixture(type, [255], new Uint8Array(0));
    assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "weight" }), /complete 256-value/);
  }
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
  index.tensors[1].offset = Number.NaN;
  assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "weight" }), /next GGUF tensor offset/);
});

test("requires the index to describe the exact supplied byte buffer", () => {
  const { bytes, index } = fixture(0, [1], new Uint8Array(4));
  assert.throws(() => decodeGGUFTensor({
    bytes,
    index: { ...index, fileBytes: bytes.length + 1 },
    tensorName: "weight"
  }), /validated GGUF index/);
});
