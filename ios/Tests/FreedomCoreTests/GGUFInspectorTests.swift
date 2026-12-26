import XCTest
@testable import FreedomCore

private struct GGUFFixtureBuilder {
    var data = Data()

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
    mutating func tokensMetadata() {
        string("tokenizer.ggml.tokens")
        u32(9); u32(8); u64(4)
        string("<unk>"); string("<s>"); string("</s>"); string("▁hello")
    }
    mutating func scoresMetadata() {
        string("tokenizer.ggml.scores")
        u32(9); u32(6); u64(4)
        for score: Float in [-10, 0, 0, -0.5] { u32(score.bitPattern) }
    }
    mutating func tokenTypesMetadata() {
        string("tokenizer.ggml.token_type")
        u32(9); u32(5); u64(4)
        for type: UInt32 in [2, 3, 3, 1] { u32(type) }
    }
    mutating func byteArrayMetadata(_ key: String, count: Int) {
        string(key)
        u32(9); u32(7); u64(UInt64(count))
        for _ in 0..<count { byte(0) }
    }
    mutating func byteArrayMetadata(_ key: String, count: Int) {
        string(key)
        u32(9); u32(7); u64(UInt64(count))
        for _ in 0..<count { byte(0) }
    }
}

final class GGUFInspectorTests: XCTestCase {
    private func fixture(
        architecture: String = "llama",
        omitKVHeads: Bool = false,
        slidingWindow: UInt32? = nil,
        chatTemplate: String? = nil,
        rmsNormEpsilon: Float? = nil
    ) -> Data {
        var builder = GGUFFixtureBuilder()
        let metadataCount = UInt64(omitKVHeads ? 17 : 18) + (slidingWindow == nil ? 0 : 1) + (chatTemplate == nil ? 0 : 1) + (rmsNormEpsilon == nil ? 0 : 1)
        let prefix = architecture
        builder.u32(0x46554747)
        builder.u32(3)
        builder.u64(1)
        builder.u64(metadataCount)
        builder.stringMetadata("general.architecture", architecture)
        builder.integerMetadata("general.alignment", 32)
        builder.stringMetadata("general.name", "tiny-native-fixture")
        builder.stringMetadata("tokenizer.ggml.model", "llama")
        if let chatTemplate { builder.stringMetadata("tokenizer.chat_template", chatTemplate) }
        builder.tokensMetadata()
        builder.scoresMetadata()
        builder.tokenTypesMetadata()
        builder.integerMetadata("tokenizer.ggml.unknown_token_id", 0)
        builder.integerMetadata("tokenizer.ggml.bos_token_id", 1)
        builder.integerMetadata("tokenizer.ggml.eos_token_id", 2)
        builder.booleanMetadata("tokenizer.ggml.add_bos_token", true)
        builder.integerMetadata("\(prefix).block_count", 1)
        builder.integerMetadata("\(prefix).context_length", 128)
        builder.integerMetadata("\(prefix).embedding_length", 4)
        builder.integerMetadata("\(prefix).feed_forward_length", 8)
        builder.integerMetadata("\(prefix).attention.head_count", 2)
        if !omitKVHeads {
            builder.integerMetadata("\(prefix).attention.head_count_kv", 1)
        }
        builder.floatMetadata("\(prefix).rope.freq_base", 10000)
        if let rmsNormEpsilon { builder.floatMetadata("\(prefix).attention.layer_norm_rms_epsilon", rmsNormEpsilon) }
        if let slidingWindow {
            builder.integerMetadata("\(prefix).attention.sliding_window", slidingWindow)
        }

        builder.string("token_embd.weight")
        builder.u32(2)
        builder.u64(4)
        builder.u64(4)
        builder.u32(0)
        builder.u64(0)
        while builder.data.count % 32 != 0 { builder.byte(0) }
        for _ in 0..<16 { builder.u32(0) }
        return builder.data
    }

    func testInspectsLlamaMetadataAndTensorIndex() throws {
        let result = try GGUFInspector.inspect(data: fixture())
        XCTAssertEqual(result.version, 3)
        XCTAssertEqual(result.architecture, "llama")
        XCTAssertEqual(result.name, "tiny-native-fixture")
        XCTAssertEqual(result.tokenizerModel, "llama")
        XCTAssertEqual(result.vocabularySize, 4)
        XCTAssertEqual(result.sentencePiece?.tokens, ["<unk>", "<s>", "</s>", "▁hello"])
        XCTAssertEqual(result.sentencePiece?.scores, [-10, 0, 0, -0.5])
        XCTAssertEqual(result.sentencePiece?.tokenTypes, [2, 3, 3, 1])
        XCTAssertEqual(result.sentencePiece?.unknownTokenId, 0)
        XCTAssertEqual(result.sentencePiece?.bosTokenId, 1)
        XCTAssertEqual(result.sentencePiece?.eosTokenId, 2)
        XCTAssertEqual(result.sentencePiece?.addBosToken, true)
        XCTAssertEqual(result.alignment, 32)
        XCTAssertEqual(result.llama?.layerCount, 1)
        XCTAssertEqual(result.llama?.contextLength, 128)
        XCTAssertEqual(result.llama?.hiddenSize, 4)
        XCTAssertEqual(result.llama?.intermediateSize, 8)
        XCTAssertEqual(result.llama?.attentionHeads, 2)
        XCTAssertEqual(result.llama?.kvHeads, 1)
        XCTAssertEqual(result.llama?.headDimension, 2)
        XCTAssertEqual(result.llama?.rmsNormEpsilon ?? 0, 1e-5, accuracy: 1e-12)
        XCTAssertEqual(result.tensors, [
            GGUFTensorDescriptor(
                name: "token_embd.weight",
                dimensions: [4, 4],
                ggmlType: 0,
                offset: 0
            )
        ])
    }

    func testInspectsModelSpecificRMSNormEpsilon() throws {
        let result = try GGUFInspector.inspect(
            data: fixture(architecture: "mistral", rmsNormEpsilon: 1e-6)
        )
        XCTAssertEqual(result.llama?.rmsNormEpsilon ?? 0, 1e-6, accuracy: 1e-8)
    }

    func testRejectsNonPositiveRMSNormEpsilon() {
        XCTAssertThrowsError(
            try GGUFInspector.inspect(data: fixture(rmsNormEpsilon: 0))
        ) {
            XCTAssertEqual($0 as? GGUFInspectionError, .incompleteLlamaConfiguration)
        }
    }

    func testInspectsChatTemplateMetadataWithoutEvaluatingIt() throws {
        let template = "{{ messages }}<|im_end|>"
        let result = try GGUFInspector.inspect(data: fixture(chatTemplate: template))
        XCTAssertEqual(result.chatTemplate, template)
    }

    func testRejectsInvalidMagicAndUnsupportedVersion() {
        var invalidMagic = fixture()
        invalidMagic[0] = 0
        XCTAssertThrowsError(try GGUFInspector.inspect(data: invalidMagic)) {
            XCTAssertEqual($0 as? GGUFInspectionError, .invalidMagic)
        }

        var unsupported = fixture()
        unsupported[4] = 2
        XCTAssertThrowsError(try GGUFInspector.inspect(data: unsupported)) {
            XCTAssertEqual($0 as? GGUFInspectionError, .unsupportedVersion)
        }
    }

    func testRejectsIncompleteLlamaConfiguration() {
        XCTAssertThrowsError(try GGUFInspector.inspect(data: fixture(omitKVHeads: true))) {
            XCTAssertEqual($0 as? GGUFInspectionError, .incompleteLlamaConfiguration)
        }
    }

    func testMistralArchitectureParsesLlamaCompatibleConfigurationAndSlidingWindow() throws {
        let result = try GGUFInspector.inspect(
            data: fixture(architecture: "mistral", slidingWindow: 64)
        )
        XCTAssertEqual(result.architecture, "mistral")
        XCTAssertEqual(result.llama?.layerCount, 1)
        XCTAssertEqual(result.llama?.contextLength, 128)
        XCTAssertEqual(result.llama?.hiddenSize, 4)
        XCTAssertEqual(result.llama?.slidingWindow, 64)
    }

    func testUnsupportedArchitectureDoesNotClaimLlamaConfiguration() throws {
        let result = try GGUFInspector.inspect(data: fixture(architecture: "qwen2"))
        XCTAssertEqual(result.architecture, "qwen2")
        XCTAssertNil(result.llama)
    }

    func testRejectsIncompleteMistralConfiguration() {
        XCTAssertThrowsError(try GGUFInspector.inspect(
            data: fixture(architecture: "mistral", omitKVHeads: true)
        )) {
            XCTAssertEqual($0 as? GGUFInspectionError, .incompleteLlamaConfiguration)
        }
    }

    func testRejectsNonPositiveMistralSlidingWindow() {
        XCTAssertThrowsError(try GGUFInspector.inspect(
            data: fixture(architecture: "mistral", slidingWindow: 0)
        )) {
            XCTAssertEqual($0 as? GGUFInspectionError, .invalidMetadata)
        }
    }

    func testRejectsOversizedMetadataArrayBeforeAllocation() {
        var builder = GGUFFixtureBuilder()
        builder.u32(0x46554747)
        builder.u32(3)
        builder.u64(1)
        builder.u64(1)
        builder.string("test.oversized_array")
        builder.u32(9)
        builder.u32(6)
        builder.u64(1_000_001)

        XCTAssertThrowsError(try GGUFInspector.inspect(data: builder.data)) {
            XCTAssertEqual($0 as? GGUFInspectionError, .invalidMetadata)
        }
    }

    func testRejectsAggregateMetadataArrayElementsBeforeExceedingBudget() {
        var builder = GGUFFixtureBuilder()
        builder.u32(0x46554747)
        builder.u32(3)
        builder.u64(1)
        builder.u64(3)
        builder.byteArrayMetadata("test.first", count: 1_000_000)
        builder.byteArrayMetadata("test.second", count: 1_000_000)
        builder.byteArrayMetadata("test.third", count: 1)

        XCTAssertThrowsError(try GGUFInspector.inspect(data: builder.data)) {
            XCTAssertEqual($0 as? GGUFInspectionError, .invalidMetadata)
        }
    }

    func testRejectsOversizedMetadataArrayBeforeAllocation() {
        var builder = GGUFFixtureBuilder()
        builder.u32(0x46554747)
        builder.u32(3)
        builder.u64(1)
        builder.u64(1)
        builder.string("test.oversized_array")
        builder.u32(9)
        builder.u32(6)
        builder.u64(1_000_001)

        XCTAssertThrowsError(try GGUFInspector.inspect(data: builder.data)) {
            XCTAssertEqual($0 as? GGUFInspectionError, .invalidMetadata)
        }
    }

    func testRejectsAggregateMetadataArrayElementsBeforeExceedingBudget() {
        var builder = GGUFFixtureBuilder()
        builder.u32(0x46554747)
        builder.u32(3)
        builder.u64(1)
        builder.u64(3)
        builder.byteArrayMetadata("test.first", count: 1_000_000)
        builder.byteArrayMetadata("test.second", count: 1_000_000)
        builder.byteArrayMetadata("test.third", count: 1)

        XCTAssertThrowsError(try GGUFInspector.inspect(data: builder.data)) {
            XCTAssertEqual($0 as? GGUFInspectionError, .invalidMetadata)
        }
    }

    func testRejectsTruncatedTensorIndex() {
        var truncated = fixture()
        truncated.removeLast(20)
        XCTAssertThrowsError(try GGUFInspector.inspect(data: truncated))
    }

    func testInspectedTensorCanBeDecodedWithoutChangingNativeShapeOrder() throws {
        let data = fixture()
        let inspection = try GGUFInspector.inspect(data: data)
        let tensor = try XCTUnwrap(inspection.tensors.first)
        let values = try GGUFTensorDecoder.decode(
            tensor,
            from: data,
            tensorDataStart: inspection.tensorDataStart
        )
        XCTAssertEqual(tensor.dimensions, [4, 4])
        XCTAssertEqual(values, Array(repeating: 0, count: 16))
    }

    func testTokenizerRejectsWhitespaceOnlyInput() {
        let inspection = try! GGUFInspector.inspect(data: fixture())
        let tokenizer = try! GGUFSentencePieceTokenizer(inspection: inspection)
        XCTAssertThrowsError(try tokenizer.encode("   ")) {
            XCTAssertEqual($0 as? GGUFSentencePieceError, .invalidInput)
        }
    }

    func testTokenizerEncodesEmbeddedSpecialTokensAsDedicatedIDs() throws {
        let vocabulary = GGUFSentencePieceVocabulary(
            tokens: ["<unk>", "<s>", "</s>", "▁hello", "<|im_start|>", "<|im_sep|>", "<|im_end|>", "user"],
            scores: [-10, 0, 0, -0.5, 0, 0, 0, -0.1],
            tokenTypes: [2, 3, 3, 1, 3, 3, 3, 1],
            bosTokenId: 1,
            eosTokenId: 2,
            unknownTokenId: 0,
            addBosToken: true
        )
        let inspection = GGUFModelInspection(
            version: 3,
            architecture: "llama",
            name: "chat-token-fixture",
            chatTemplate: "<|im_start|>{{ messages }}<|im_end|>",
            alignment: 32,
            tokenizerModel: "llama",
            vocabularySize: vocabulary.tokens.count,
            sentencePiece: vocabulary,
            llama: nil,
            tensorDataStart: 0,
            tensors: []
        )
        let tokenizer = try GGUFSentencePieceTokenizer(inspection: inspection)
        XCTAssertEqual(
            try tokenizer.encode("<|im_start|>user<|im_sep|> hello<|im_end|>"),
            [1, 4, 7, 5, 3, 6]
        )
        XCTAssertEqual(try tokenizer.decode([1, 4, 7, 5, 3, 6]), "user hello")
    }

    func testNativeSentencePieceTokenizerEncodesAndDecodesGGUFVocabulary() throws {
        let inspection = try GGUFInspector.inspect(data: fixture())
        let tokenizer = try GGUFSentencePieceTokenizer(inspection: inspection)
        XCTAssertEqual(try tokenizer.encode("hello"), [1, 3])
        XCTAssertEqual(try tokenizer.decode([1, 3]), "hello")
        XCTAssertTrue(try tokenizer.encode("other").contains(0))
        XCTAssertThrowsError(try tokenizer.decode([999]))
    }
}
