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



test("decodes Q4_1 affine blocks and signed Q8_0 blocks", () => {
  const q4 = new Uint8Array(20);
  const q4View = new DataView(q4.buffer);
  q4View.setUint16(0, 0x3c00, true);
  q4View.setUint16(2, 0x3800, true);
  q4.fill(0x21, 4);
  const q4Fixture = fixture(3, [32], q4);
  const q4Values = decodeGGUFTensor({ bytes: q4Fixture.bytes, index: q4Fixture.index, tensorName: "weight" }).data;
  assert.equal(q4Values[0], 1.5);
  assert.equal(q4Values[16], 2.5);

  const q8 = new Uint8Array(34);
  new DataView(q8.buffer).setUint16(0, 0x3c00, true);
  q8[2] = 0xff;
  q8[3] = 1;
  q8[4] = 0x80;
  const q8Fixture = fixture(8, [32], q8);
  const q8Values = decodeGGUFTensor({ bytes: q8Fixture.bytes, index: q8Fixture.index, tensorName: "weight" }).data;
  assert.deepEqual([...q8Values.slice(0, 3)], [-1, 1, -128]);
});

test("decodes Q5_0 and Q5_1 fifth-bit planes", () => {
  const q5_0 = new Uint8Array(22);
  new DataView(q5_0.buffer).setUint16(0, 0x3c00, true);
  q5_0.fill(0xff, 2, 6);
  q5_0.fill(0x21, 6);
  const q5_0Fixture = fixture(6, [32], q5_0);
  const q5_0Values = decodeGGUFTensor({ bytes: q5_0Fixture.bytes, index: q5_0Fixture.index, tensorName: "weight" }).data;
  assert.equal(q5_0Values[0], 1);
  assert.equal(q5_0Values[16], 2);

  const q5_1 = new Uint8Array(24);
  const q5_1View = new DataView(q5_1.buffer);
  q5_1View.setUint16(0, 0x3c00, true);
  q5_1View.setUint16(2, 0x3800, true);
  q5_1.fill(0xff, 4, 8);
  q5_1.fill(0x21, 8);
  const q5_1Fixture = fixture(7, [32], q5_1);
  const q5_1Values = decodeGGUFTensor({ bytes: q5_1Fixture.bytes, index: q5_1Fixture.index, tensorName: "weight" }).data;
  assert.equal(q5_1Values[0], 17.5);
  assert.equal(q5_1Values[16], 18.5);
});

test("decodes Q5 high-bit planes at their exact token positions", () => {
  const q5_0 = new Uint8Array(22);
  new DataView(q5_0.buffer).setUint16(0, 0x3c00, true);
  q5_0.set([0x01, 0x02, 0x04, 0x08], 2);
  const q5_0Fixture = fixture(6, [32], q5_0);
  const q5_0Values = decodeGGUFTensor({ bytes: q5_0Fixture.bytes, index: q5_0Fixture.index, tensorName: "weight" }).data;
  assert.deepEqual([q5_0Values[0], q5_0Values[1], q5_0Values[8], q5_0Values[9],
    q5_0Values[16], q5_0Values[18], q5_0Values[27]], [0, -16, -16, 0, -16, 0, 0]);

  const q5_1 = new Uint8Array(24);
  const view = new DataView(q5_1.buffer);
  view.setUint16(0, 0x3c00, true);
  view.setUint16(2, 0x3800, true);
  q5_1.set([0x01, 0x02, 0x04, 0x08], 4);
  const q5_1Fixture = fixture(7, [32], q5_1);
  const q5_1Values = decodeGGUFTensor({ bytes: q5_1Fixture.bytes, index: q5_1Fixture.index, tensorName: "weight" }).data;
  assert.deepEqual([q5_1Values[0], q5_1Values[1], q5_1Values[8], q5_1Values[9],
    q5_1Values[16], q5_1Values[18], q5_1Values[27]], [16.5, 0.5, 0.5, 16.5, 0.5, 16.5, 16.5]);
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
  const expected = [0, 0, 0, 0, 807.5, 314, 576.5, 69];
  for (let block = 0; block < expected.length; block += 1) {
    assert.deepEqual(
      [...values.slice(block * 32, (block + 1) * 32)],
      new Array(32).fill(expected[block])
    );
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
  for (const type of [2, 3, 6, 7, 8]) {
    index.tensors[0].ggmlType = type;
    index.tensors[0].shape = [31];
    assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "weight" }), /complete 32-value/);
  }
  for (const type of [12, 13]) {
    index.tensors[0].ggmlType = type;
    index.tensors[0].shape = [255];
    assert.throws(() => decodeGGUFTensor({ bytes, index, tensorName: "weight" }), /complete 256-value/);
  }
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
