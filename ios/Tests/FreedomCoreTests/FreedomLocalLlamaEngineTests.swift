import XCTest
@testable import FreedomCore
#if canImport(CryptoKit)
import CryptoKit

private struct TinyGGUFBuilder {
    private(set) var data = Data()
    private var tensorPayloads: [(name: String, shape: [Int], values: [Float])] = []

    mutating func byte(_ value: UInt8) { data.append(value) }
    mutating func u32(_ value: UInt32) {
        for shift in stride(from: 0, through: 24, by: 8) {
            byte(UInt8((value >> UInt32(shift)) & 0xff))
        }
    }
    mutating func u64(_ value: UInt64) {
        for shift in stride(from: 0, through: 56, by: 8) {
            byte(UInt8((value >> UInt64(shift)) & 0xff))
        }
    }
    mutating func string(_ value: String) {
        let bytes = Data(value.utf8)
        u64(UInt64(bytes.count))
        data.append(bytes)
    }
    mutating func stringMetadata(_ key: String, _ value: String) {
        string(key); u32(8); string(value)
    }
    mutating func integerMetadata(_ key: String, _ value: UInt32) {
        string(key); u32(4); u32(value)
    }
    mutating func floatMetadata(_ key: String, _ value: Float) {
        string(key); u32(6); u32(value.bitPattern)
    }
    mutating func booleanMetadata(_ key: String, _ value: Bool) {
        string(key); u32(7); byte(value ? 1 : 0)
    }
    mutating func stringArray(_ key: String, _ values: [String]) {
        string(key); u32(9); u32(8); u64(UInt64(values.count))
        for value in values { string(value) }
    }
    mutating func floatArray(_ key: String, _ values: [Float]) {
        string(key); u32(9); u32(6); u64(UInt64(values.count))
        for value in values { u32(value.bitPattern) }
    }
    mutating func integerArray(_ key: String, _ values: [UInt32]) {
        string(key); u32(9); u32(5); u64(UInt64(values.count))
        for value in values { u32(value) }
    }
    mutating func tensor(_ name: String, shape: [Int], values: [Float]) {
        precondition(shape.reduce(1, *) == values.count)
        tensorPayloads.append((name, shape, values))
    }
    private mutating func align(_ alignment: Int) {
        while data.count % alignment != 0 { byte(0) }
    }

    mutating func build(architecture: String = "llama") -> Data {
        u32(0x46554747); u32(3)
        u64(UInt64(tensorPayloads.count)); u64(18)
        stringMetadata("general.architecture", architecture)
        integerMetadata("general.alignment", 32)
        stringMetadata("general.name", "freedom-tiny-e2e")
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
        integerMetadata("llama.embedding_length", 4)
        integerMetadata("llama.feed_forward_length", 8)
        integerMetadata("llama.attention.head_count", 2)
        integerMetadata("llama.attention.head_count_kv", 1)
        floatMetadata("llama.rope.freq_base", 10_000)

        var offset = 0
        for tensor in tensorPayloads {
            offset = (offset + 31) & ~31
            string(tensor.name)
            u32(UInt32(tensor.shape.count))
            for dimension in tensor.shape.reversed() { u64(UInt64(dimension)) }
            u32(0)
            u64(UInt64(offset))
            offset += tensor.values.count * MemoryLayout<Float>.stride
        }
        align(32)
        for tensor in tensorPayloads {
            align(32)
            for value in tensor.values { u32(value.bitPattern) }
        }
        return data
    }
}

final class FreedomLocalLlamaEngineTests: XCTestCase {
    private func tinyModelData(includeOutput: Bool = true, architecture: String = "llama") -> Data {
        var builder = TinyGGUFBuilder()
        builder.tensor("token_embd.weight", shape: [4, 4], values: [
            0, 0, 0, 0,
            0, 0, 0, 0,
            0, 0, 0, 0,
            1, 0, 0, 0
        ])
        builder.tensor("output_norm.weight", shape: [4], values: [1, 1, 1, 1])
        if includeOutput {
            builder.tensor("output.weight", shape: [4, 4], values: [
                0, 0, 0, 0,
                0, 0, 0, 0,
                0, 0, 0, 0,
                1, 0, 0, 0
            ])
        }
        builder.tensor("blk.0.attn_norm.weight", shape: [4], values: [1, 1, 1, 1])
        builder.tensor("blk.0.attn_q.weight", shape: [4, 4], values: Array(repeating: 0, count: 16))
        builder.tensor("blk.0.attn_k.weight", shape: [2, 4], values: Array(repeating: 0, count: 8))
        builder.tensor("blk.0.attn_v.weight", shape: [2, 4], values: Array(repeating: 0, count: 8))
        builder.tensor("blk.0.attn_output.weight", shape: [4, 4], values: Array(repeating: 0, count: 16))
        builder.tensor("blk.0.ffn_norm.weight", shape: [4], values: [1, 1, 1, 1])
        builder.tensor("blk.0.ffn_gate.weight", shape: [8, 4], values: Array(repeating: 0, count: 32))
        builder.tensor("blk.0.ffn_up.weight", shape: [8, 4], values: Array(repeating: 0, count: 32))
        builder.tensor("blk.0.ffn_down.weight", shape: [4, 8], values: Array(repeating: 0, count: 32))
        return builder.build(architecture: architecture)
    }



    func testSupportsTiedEmbeddingOutputWhenOutputTensorIsAbsent() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        try tinyModelData(includeOutput: false).write(to: source, options: .atomic)

        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(
            from: source,
            licenseIdentifier: "test-fixture"
        )
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 1_000,
            maximumKVCacheBytes: 1_024
        )
        let info = try await engine.load(manifest: manifest, from: vault)
        XCTAssertEqual(info.tensorCount, 11)
        XCTAssertEqual(info.decodedWeightElements, 172)
        let generated = try await engine.generate(prompt: "hello", maximumNewTokens: 2)
        XCTAssertEqual(generated, "hello hello")
    }

    func testFinalRequestedTokenDoesNotRequireAnotherKVCacheSlot() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        try tinyModelData().write(to: source, options: .atomic)

        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(
            from: source,
            licenseIdentifier: "test-fixture"
        )
        // The prompt consumes two KV positions (BOS + "hello"). This budget
        // intentionally has room for exactly those two positions, not a
        // speculative forward pass after the one requested output token.
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 1_000,
            maximumKVCacheBytes: 32
        )
        _ = try await engine.load(manifest: manifest, from: vault)
        let generated = try await engine.generate(prompt: "hello", maximumNewTokens: 1)
        XCTAssertEqual(generated, "hello")
    }

    func testFailedReplacementPreservesPreviouslyLoadedModel() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let validSource = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        let invalidSource = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: validSource)
            try? fileManager.removeItem(at: invalidSource)
        }
        try tinyModelData().write(to: validSource, options: .atomic)
        try tinyModelData(architecture: "unsupported").write(to: invalidSource, options: .atomic)

        let vault = try LocalModelVault(rootURL: root)
        let validManifest = try await vault.importGGUF(
            from: validSource,
            licenseIdentifier: "test-fixture"
        )
        let invalidManifest = try await vault.importGGUF(
            from: invalidSource,
            licenseIdentifier: "test-fixture"
        )
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 1_000,
            maximumKVCacheBytes: 1_024
        )
        _ = try await engine.load(manifest: validManifest, from: vault)

        do {
            _ = try await engine.load(manifest: invalidManifest, from: vault)
            XCTFail("An unsupported replacement model must not load.")
        } catch {
            XCTAssertEqual(error as? FreedomLocalInferenceError, .unsupportedModel)
        }

        let activeInfo = await engine.modelInfo
        XCTAssertEqual(activeInfo?.modelId, validManifest.modelId)
        let stillLoaded = await engine.isLoaded
        XCTAssertTrue(stillLoaded)
        let generated = try await engine.generate(prompt: "hello", maximumNewTokens: 1)
        XCTAssertEqual(generated, "hello")
    }

    func testImportsLoadsAndGeneratesThroughFirstPartyPipeline() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        try tinyModelData().write(to: source, options: .atomic)

        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(
            from: source,
            licenseIdentifier: "test-fixture"
        )
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 1_000,
            maximumKVCacheBytes: 1_024
        )

        let info = try await engine.load(manifest: manifest, from: vault)
        XCTAssertEqual(info.architecture, "llama")
        XCTAssertEqual(info.contextLength, 8)
        XCTAssertEqual(info.vocabularySize, 4)
        XCTAssertEqual(info.tensorCount, 12)
        XCTAssertEqual(info.decodedWeightElements, 188)
        let loaded = await engine.isLoaded
        XCTAssertTrue(loaded)

        let generated = try await engine.generate(prompt: "hello", maximumNewTokens: 2)
        XCTAssertEqual(generated, "hello hello")

        await engine.unload()
        let unloaded = await engine.isLoaded
        XCTAssertFalse(unloaded)
    }

    func testRejectsModelLargerThanConfiguredFileBudget() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        let modelData = tinyModelData()
        try modelData.write(to: source, options: .atomic)
        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(from: source, licenseIdentifier: "test-fixture")
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: modelData.count - 1,
            maximumDecodedElements: 1_000,
            maximumKVCacheBytes: 1_024
        )

        do {
            _ = try await engine.load(manifest: manifest, from: vault)
            XCTFail("A model larger than the configured file budget must be rejected.")
        } catch {
            XCTAssertEqual(error as? FreedomLocalInferenceError, .unsupportedModel)
        }
        let loaded = await engine.isLoaded
        XCTAssertFalse(loaded)
    }

    func testRejectsDecodedWeightsOverConfiguredElementBudget() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        try tinyModelData().write(to: source, options: .atomic)
        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(from: source, licenseIdentifier: "test-fixture")
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 100,
            maximumKVCacheBytes: 1_024
        )

        do {
            _ = try await engine.load(manifest: manifest, from: vault)
            XCTFail("Decoded weights larger than the configured element budget must be rejected.")
        } catch {
            XCTAssertEqual(error as? FreedomLocalInferenceError, .decodedWeightsExceedBudget)
        }
        let loaded = await engine.isLoaded
        XCTAssertFalse(loaded)
    }

    func testRejectsInvalidGenerationLimitsAndOversizedPrompt() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        try tinyModelData().write(to: source, options: .atomic)
        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(from: source, licenseIdentifier: "test-fixture")
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 1_000,
            maximumKVCacheBytes: 1_024
        )
        _ = try await engine.load(manifest: manifest, from: vault)

        for limit in [0, 513] {
            do {
                _ = try await engine.generate(prompt: "hello", maximumNewTokens: limit)
                XCTFail("Invalid generation limit \\(limit) must be rejected.")
            } catch {
                XCTAssertEqual(error as? FreedomLocalInferenceError, .invalidGenerationLimit)
            }
        }
        do {
            _ = try await engine.generate(prompt: String(repeating: "x", count: 129), maximumNewTokens: 1)
            XCTFail("An oversized prompt must be rejected before tokenization.")
        } catch {
            XCTAssertEqual(error as? FreedomLocalInferenceError, .invalidGenerationLimit)
        }
    }
}
#endif
