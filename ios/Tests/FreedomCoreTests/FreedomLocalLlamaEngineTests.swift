import XCTest
@testable import FreedomCore
#if canImport(CryptoKit)
import CryptoKit

private struct TinyGGUFBuilder {
    private(set) var data = Data()
    var architecture = "llama"
    var contextLength: UInt32 = 8
    var slidingWindow: UInt32?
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

    mutating func build() -> Data {
        u32(0x46554747); u32(3)
        u64(UInt64(tensorPayloads.count))
        u64(UInt64(18 + (slidingWindow == nil ? 0 : 1)))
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
        let prefix = architecture
        integerMetadata("\(prefix).block_count", 1)
        integerMetadata("\(prefix).context_length", contextLength)
        integerMetadata("\(prefix).embedding_length", 4)
        integerMetadata("\(prefix).feed_forward_length", 8)
        integerMetadata("\(prefix).attention.head_count", 2)
        integerMetadata("\(prefix).attention.head_count_kv", 1)
        floatMetadata("\(prefix).rope.freq_base", 10_000)
        if let slidingWindow {
            integerMetadata("\(prefix).attention.sliding_window", slidingWindow)
        }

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
    private func tinyModelData(
        contextLength: UInt32 = 8,
        includeOutput: Bool = true,
        architecture: String = "llama",
        slidingWindow: UInt32? = nil
    ) -> Data {
        var builder = TinyGGUFBuilder()
        builder.contextLength = contextLength
        builder.architecture = architecture
        builder.slidingWindow = slidingWindow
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
        return builder.build()
    }




    func testImportsLoadsAndGeneratesTinyMistralModelWithSlidingWindow() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        try tinyModelData(
            architecture: "mistral",
            slidingWindow: 4
        ).write(to: source, options: .atomic)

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
        XCTAssertEqual(info.architecture, "mistral")
        XCTAssertEqual(info.contextLength, 8)
        let generated = try await engine.generate(prompt: "hello", maximumNewTokens: 2)
        XCTAssertEqual(generated, "hello hello")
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

    func testPromptCanFillEntireContextWhenOneOutputTokenIsRequested() async throws {
        let fileManager = FileManager.default
        let root = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let source = fileManager.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        defer {
            try? fileManager.removeItem(at: root)
            try? fileManager.removeItem(at: source)
        }
        try tinyModelData(contextLength: 8).write(to: source, options: .atomic)

        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(
            from: source,
            licenseIdentifier: "test-fixture"
        )
        let engine = try FreedomLocalLlamaEngine(
            maximumModelBytes: 1_000_000,
            maximumDecodedElements: 1_000,
            maximumKVCacheBytes: 128
        )
        _ = try await engine.load(manifest: manifest, from: vault)

        // BOS plus seven prompt tokens exactly fills the eight-token context.
        // The next-token logits are already available; no ninth KV slot is needed.
        let generated = try await engine.generate(
            prompt: "hello hello hello hello hello hello hello",
            maximumNewTokens: 1
        )
        XCTAssertEqual(generated, "hello")
    }

    func testRejectsOversizedChatMessageBeforeRenderingPrompt() async throws {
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
        _ = try await engine.load(manifest: manifest, from: vault)

        do {
            _ = try await engine.generate(
                messages: [ChatMessage(role: .user, text: String(repeating: "x", count: 129))],
                systemPrompt: "S",
                maximumNewTokens: 1
            )
            XCTFail("Expected the pre-render prompt budget to reject the oversized message.")
        } catch {
            XCTAssertEqual(error as? FreedomLocalInferenceError, .invalidGenerationLimit)
        }
    }

    func testGeneratesChatMessagesThroughTheFirstPartyEngine() async throws {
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
        _ = try await engine.load(manifest: manifest, from: vault)

        let generated = try await engine.generate(
            messages: [ChatMessage(role: .user, text: "hello")],
            systemPrompt: "",
            maximumNewTokens: 1
        )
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
}
#endif
