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
    mutating func tokensMetadata() {
        string("tokenizer.ggml.tokens")
        u32(9); u32(8); u64(4)
        string("<unk>"); string("<s>"); string("</s>"); string("▁hello")
    }
}

final class GGUFInspectorTests: XCTestCase {
    private func fixture(architecture: String = "llama", omitKVHeads: Bool = false) -> Data {
        var builder = GGUFFixtureBuilder()
        let metadataCount: UInt64 = omitKVHeads ? 11 : 12
        builder.u32(0x46554747)
        builder.u32(3)
        builder.u64(1)
        builder.u64(metadataCount)
        builder.stringMetadata("general.architecture", architecture)
        builder.integerMetadata("general.alignment", 32)
        builder.stringMetadata("general.name", "tiny-native-fixture")
        builder.stringMetadata("tokenizer.ggml.model", "llama")
        builder.tokensMetadata()
        builder.integerMetadata("llama.block_count", 1)
        builder.integerMetadata("llama.context_length", 128)
        builder.integerMetadata("llama.embedding_length", 4)
        builder.integerMetadata("llama.feed_forward_length", 8)
        builder.integerMetadata("llama.attention.head_count", 2)
        if !omitKVHeads {
            builder.integerMetadata("llama.attention.head_count_kv", 1)
        }
        builder.floatMetadata("llama.rope.freq_base", 10000)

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
        XCTAssertEqual(result.alignment, 32)
        XCTAssertEqual(result.llama?.layerCount, 1)
        XCTAssertEqual(result.llama?.contextLength, 128)
        XCTAssertEqual(result.llama?.hiddenSize, 4)
        XCTAssertEqual(result.llama?.intermediateSize, 8)
        XCTAssertEqual(result.llama?.attentionHeads, 2)
        XCTAssertEqual(result.llama?.kvHeads, 1)
        XCTAssertEqual(result.llama?.headDimension, 2)
        XCTAssertEqual(result.tensors, [
            GGUFTensorDescriptor(
                name: "token_embd.weight",
                dimensions: [4, 4],
                ggmlType: 0,
                offset: 0
            )
        ])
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

    func testNonLlamaArchitectureDoesNotClaimLlamaConfiguration() throws {
        let result = try GGUFInspector.inspect(data: fixture(architecture: "mistral"))
        XCTAssertEqual(result.architecture, "mistral")
        XCTAssertNil(result.llama)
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
}
