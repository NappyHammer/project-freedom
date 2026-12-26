import XCTest
@testable import FreedomCore
#if canImport(CryptoKit)
import CryptoKit

private struct QuantizedTinyGGUFBuilder {
    private(set) var data = Data()
    private var tensors: [(name: String, shape: [Int], type: UInt32, payload: Data)] = []

    private mutating func byte(_ value: UInt8) { data.append(value) }
    private mutating func u32(_ value: UInt32) {
        for shift in stride(from: 0, through: 24, by: 8) {
            byte(UInt8((value >> UInt32(shift)) & 0xff))
        }
    }
    private mutating func u64(_ value: UInt64) {
        for shift in stride(from: 0, through: 56, by: 8) {
            byte(UInt8((value >> UInt64(shift)) & 0xff))
        }
    }
    private mutating func string(_ value: String) {
        let bytes = Data(value.utf8)
        u64(UInt64(bytes.count))
        data.append(bytes)
    }
    private mutating func stringMetadata(_ key: String, _ value: String) {
        string(key); u32(8); string(value)
    }
    private mutating func integerMetadata(_ key: String, _ value: UInt32) {
        string(key); u32(4); u32(value)
    }
    private mutating func floatMetadata(_ key: String, _ value: Float) {
        string(key); u32(6); u32(value.bitPattern)
    }
    private mutating func booleanMetadata(_ key: String, _ value: Bool) {
        string(key); u32(7); byte(value ? 1 : 0)
    }
    private mutating func stringArray(_ key: String, _ values: [String]) {
        string(key); u32(9); u32(8); u64(UInt64(values.count))
        for value in values { string(value) }
    }
    private mutating func floatArray(_ key: String, _ values: [Float]) {
        string(key); u32(9); u32(6); u64(UInt64(values.count))
        for value in values { u32(value.bitPattern) }
    }
    private mutating func integerArray(_ key: String, _ values: [UInt32]) {
        string(key); u32(9); u32(5); u64(UInt64(values.count))
        for value in values { u32(value) }
    }
    private mutating func align(_ alignment: Int) {
        while data.count % alignment != 0 { byte(0) }
    }

    mutating func floatTensor(_ name: String, shape: [Int], values: [Float]) {
        precondition(shape.reduce(1, *) == values.count)
        var payload = Data()
        for value in values {
            let bits = value.bitPattern
            for shift in stride(from: 0, through: 24, by: 8) {
                payload.append(UInt8((bits >> UInt32(shift)) & 0xff))
            }
        }
        tensors.append((name, shape, 0, payload))
    }

    mutating func q5_0Tensor(_ name: String, rows: Int, columns: Int) {
        precondition(columns.isMultiple(of: 32))
        var payload = Data()
        for _ in 0..<(rows * (columns / 32)) {
            // d = 0, qh = 0, qs = 0: a valid all-zero Q5_0 block.
            payload.append(contentsOf: [UInt8](repeating: 0, count: 22))
        }
        tensors.append((name, [columns, rows], 6, payload))
    }

    mutating func build() -> Data {
        u32(0x46554747); u32(3)
        u64(UInt64(tensors.count)); u64(18)
        stringMetadata("general.architecture", "llama")
        integerMetadata("general.alignment", 32)
        stringMetadata("general.name", "freedom-tiny-q5-e2e")
        stringMetadata("tokenizer.ggml.model", "llama")
        stringArray("tokenizer.ggml.tokens", ["<unk>", "<s>", "</s>", "▁hello"])
        floatArray("tokenizer.ggml.scores", [-10, 0, 0, -0.5])
        integerArray("tokenizer.ggml.token_type", [2, 3, 3, 1])
        integerMetadata("tokenizer.ggml.unknown_token_id", 0)
        integerMetadata("tokenizer.ggml.bos_token_id", 1)
        integerMetadata("tokenizer.ggml.eos_token_id", 2)
        booleanMetadata("tokenizer.ggml.add_bos_token", true)
        integerMetadata("llama.block_count", 1)
        integerMetadata("llama.context_length", 8)
        integerMetadata("llama.embedding_length", 32)
        integerMetadata("llama.feed_forward_length", 32)
        integerMetadata("llama.attention.head_count", 1)
        integerMetadata("llama.attention.head_count_kv", 1)
        floatMetadata("llama.rope.freq_base", 10_000)

        var relativeOffset = 0
        for tensor in tensors {
            relativeOffset = (relativeOffset + 31) & ~31
            string(tensor.name)
            u32(UInt32(tensor.shape.count))
            for dimension in tensor.shape.reversed() { u64(UInt64(dimension)) }
            u32(tensor.type)
            u64(UInt64(relativeOffset))
            relativeOffset += tensor.payload.count
        }
        align(32)
        for tensor in tensors {
            align(32)
            data.append(tensor.payload)
        }
        return data
    }
}

final class FreedomLocalLlamaQuantizedEngineTests: XCTestCase {
    func testImportsLoadsAndGeneratesWithCompressedQ5Projection() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }

        var builder = QuantizedTinyGGUFBuilder()
        builder.floatTensor("token_embd.weight", shape: [32, 4], values: {
            var values = [Float](repeating: 0, count: 128)
            values[3 * 32] = 1
            return values
        }())
        builder.floatTensor("output_norm.weight", shape: [32], values: [Float](repeating: 1, count: 32))
        builder.floatTensor("output.weight", shape: [32, 4], values: {
            var values = [Float](repeating: 0, count: 128)
            values[3 * 32] = 1
            return values
        }())
        builder.floatTensor("blk.0.attn_norm.weight", shape: [32], values: [Float](repeating: 1, count: 32))
        builder.q5_0Tensor("blk.0.attn_q.weight", rows: 32, columns: 32)
        builder.floatTensor("blk.0.attn_k.weight", shape: [32, 32], values: [Float](repeating: 0, count: 1_024))
        builder.floatTensor("blk.0.attn_v.weight", shape: [32, 32], values: [Float](repeating: 0, count: 1_024))
        builder.floatTensor("blk.0.attn_output.weight", shape: [32, 32], values: [Float](repeating: 0, count: 1_024))
        builder.floatTensor("blk.0.ffn_norm.weight", shape: [32], values: [Float](repeating: 1, count: 32))
        builder.floatTensor("blk.0.ffn_gate.weight", shape: [32, 32], values: [Float](repeating: 0, count: 1_024))
        builder.floatTensor("blk.0.ffn_up.weight", shape: [32, 32], values: [Float](repeating: 0, count: 1_024))
        builder.floatTensor("blk.0.ffn_down.weight", shape: [32, 32], values: [Float](repeating: 0, count: 1_024))
        try builder.build().write(to: source, options: .atomic)

        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(from: source, licenseIdentifier: "test-fixture")
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 7_000,
            maximumKVCacheBytes: 4_096
        )
        let info = try await engine.load(manifest: manifest, from: vault)

        XCTAssertEqual(info.architecture, "llama")
        XCTAssertEqual(info.tensorCount, 12)
        XCTAssertEqual(info.decodedWeightElements, 6_464)
        let generated = try await engine.generate(prompt: "hello", maximumNewTokens: 1)
        XCTAssertEqual(generated, "hello")
    }
}
#endif
