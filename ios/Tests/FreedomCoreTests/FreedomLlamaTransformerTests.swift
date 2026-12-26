import XCTest
@testable import FreedomCore


private final class RecordingMatrixExecutor: FreedomMatrixMultiplying, @unchecked Sendable {
    private(set) var calls = 0

    func multiply(
        lhs: [Float],
        rhs: [Float],
        rows: Int,
        inner: Int,
        columns: Int
    ) throws -> [Float] {
        calls += 1
        return try FreedomTensorMath.matrixMultiply(
            lhs: lhs, rhs: rhs, rows: rows, inner: inner, columns: columns
        )
    }
}

final class FreedomLlamaTransformerTests: XCTestCase {
    private func configuration(
        contextLength: Int = 8,
        rmsNormEpsilon: Double = 1e-5
    ) throws -> FreedomLlamaConfiguration {
        try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1,
            contextLength: contextLength,
            hiddenSize: 4,
            intermediateSize: 8,
            attentionHeads: 2,
            kvHeads: 1,
            headDimension: 2,
            vocabularySize: 4,
            ropeTheta: 10_000,
            rmsNormEpsilon: rmsNormEpsilon
        ))
    }

    private func weights() -> [String: [Float]] {
        [
            "token_embd.weight": [Float](repeating: 0, count: 16),
            "output_norm.weight": [Float](repeating: 1, count: 4),
            "output.weight": [Float](repeating: 0, count: 16),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 4),
            "blk.0.attn_q.weight": [Float](repeating: 0, count: 16),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 8),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 8),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 16),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 4),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 32),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 32),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 32)
        ]
    }

    func testModelRMSNormEpsilonChangesFinalNormalization() throws {
        var modelWeights = weights()
        modelWeights["token_embd.weight"] = [
            1, 2, 3, 4,
            0, 0, 0, 0,
            0, 0, 0, 0,
            0, 0, 0, 0
        ]
        modelWeights["output.weight"] = [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1
        ]
        let standard = try FreedomLlamaTransformer(
            configuration: configuration(rmsNormEpsilon: 1e-5),
            weights: modelWeights
        )
        let largerEpsilon = try FreedomLlamaTransformer(
            configuration: configuration(rmsNormEpsilon: 1),
            weights: modelWeights
        )
        let standardLogits = try standard.forward(tokenID: 0, position: 0).logits
        let largerEpsilonLogits = try largerEpsilon.forward(tokenID: 0, position: 0).logits
        XCTAssertNotEqual(standardLogits, largerEpsilonLogits)
    }

    func testMatchesIndependentSingleTokenGroupedQueryAttentionReference() throws {
        var modelWeights = weights()
        modelWeights["token_embd.weight"] = [
            1, 2, 3, 4,
            0, 0, 0, 0,
            0, 0, 0, 0,
            0, 0, 0, 0
        ]
        // Two query heads share one KV head. Zero Q/K makes the one-token
        // attention probability exactly one; V projects the first normalized
        // hidden component, which is repeated into both query-head outputs.
        modelWeights["blk.0.attn_v.weight"] = [
            1, 0, 0, 0,
            0, 0, 0, 0
        ]
        modelWeights["blk.0.attn_output.weight"] = [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1
        ]
        modelWeights["output.weight"] = [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1
        ]
        let model = try FreedomLlamaTransformer(
            configuration: configuration(),
            weights: modelWeights
        )

        let epsilon: Float = 1e-5
        let inputNorm = 1 / sqrt(Float(7.5) + epsilon)
        let residual: [Float] = [1 + inputNorm, 2, 3 + inputNorm, 4]
        let meanSquare = residual.reduce(Float.zero) { $0 + $1 * $1 } / 4
        let outputNorm = 1 / sqrt(meanSquare + epsilon)
        let expected = residual.map { $0 * outputNorm }

        let actual = try model.forward(tokenID: 0, position: 0).logits
        XCTAssertEqual(actual.count, expected.count)
        for (value, reference) in zip(actual, expected) {
            XCTAssertEqual(value, reference, accuracy: 1e-5)
        }
    }

    func testRunsSingleTokenAndAdvancesGroupedQueryKVCache() throws {
        let model = try FreedomLlamaTransformer(
            configuration: configuration(),
            weights: weights()
        )
        let first = try model.forward(tokenID: 1, position: 0)
        XCTAssertEqual(first.logits.count, 4)
        XCTAssertEqual(first.logits, [0, 0, 0, 0])
        XCTAssertEqual(first.cache.position, 1)
        XCTAssertEqual(first.cache.layers.count, 1)
        XCTAssertEqual(first.cache.layers[0].keys.count, 2)
        XCTAssertEqual(first.cache.layers[0].values.count, 2)

        let second = try model.forward(tokenID: 2, position: 1, cache: first.cache)
        XCTAssertEqual(second.logits.count, 4)
        XCTAssertTrue(first.cache === second.cache)
        XCTAssertEqual(first.cache.position, 2)
        XCTAssertEqual(second.cache.position, 2)
        XCTAssertEqual(second.cache.layers[0].keys.count, 4)
        XCTAssertEqual(second.cache.layers[0].values.count, 4)
    }

    func testRejectsInvalidTokenPositionAndCache() throws {
        let model = try FreedomLlamaTransformer(
            configuration: configuration(contextLength: 1),
            weights: weights()
        )
        XCTAssertThrowsError(try model.forward(tokenID: 4, position: 0))
        XCTAssertThrowsError(try model.forward(tokenID: 0, position: 1))
        XCTAssertThrowsError(try model.forward(tokenID: 0, position: 0, cache:
            FreedomLlamaKVCache(position: 1, layers: [])
        ))
    }

    func testRejectsMissingMalformedAndNonFiniteWeights() throws {
        var missing = weights()
        missing.removeValue(forKey: "blk.0.attn_q.weight")
        XCTAssertThrowsError(try FreedomLlamaTransformer(
            configuration: configuration(), weights: missing
        )) {
            XCTAssertEqual($0 as? FreedomLlamaError, .missingWeight("blk.0.attn_q.weight"))
        }

        var malformed = weights()
        malformed["blk.0.attn_q.weight"] = [0]
        XCTAssertThrowsError(try FreedomLlamaTransformer(
            configuration: configuration(), weights: malformed
        ))

        var nonFinite = weights()
        nonFinite["output.weight"]?[0] = .infinity
        XCTAssertThrowsError(try FreedomLlamaTransformer(
            configuration: configuration(), weights: nonFinite
        ))
    }

    func testRoutesAllLinearProjectionsThroughInjectedMatrixExecutor() throws {
        let executor = RecordingMatrixExecutor()
        let model = try FreedomLlamaTransformer(
            configuration: configuration(),
            weights: weights(),
            matrixExecutor: executor
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 8)
    }
    func testUsesCompressedQ4KWeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        let values: [String: [Float]] = [
            "token_embd.weight": [Float](repeating: 1, count: 512),
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight",
            dimensions: [256, 256],
            ggmlType: 12,
            offset: 0
        )
        let modelData = Data(repeating: 0, count: 256 * 144)
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: modelData,
            tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedQ5KWeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        let values: [String: [Float]] = [
            "token_embd.weight": [Float](repeating: 1, count: 512),
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight",
            dimensions: [256, 256],
            ggmlType: 13,
            offset: 0
        )
        let modelData = Data(repeating: 0, count: 256 * 176)
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: modelData,
            tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedQ6KWeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        let values: [String: [Float]] = [
            "token_embd.weight": [Float](repeating: 1, count: 512),
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight",
            dimensions: [256, 256],
            ggmlType: 14,
            offset: 0
        )
        let modelData = Data(repeating: 0, count: 256 * 210)
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: modelData,
            tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedQ2KWeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        let values: [String: [Float]] = [
            "token_embd.weight": [Float](repeating: 1, count: 512),
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight",
            dimensions: [256, 256],
            ggmlType: 10,
            offset: 0
        )
        let modelData = Data(repeating: 0, count: 256 * 84)
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: modelData,
            tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedQ3KWeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        let values: [String: [Float]] = [
            "token_embd.weight": [Float](repeating: 1, count: 512),
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight",
            dimensions: [256, 256],
            ggmlType: 11,
            offset: 0
        )
        let modelData = Data(repeating: 0, count: 256 * 110)
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: modelData,
            tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testLoadsAndReadsQ4KTokenEmbeddingsWithoutExpandingVocabulary() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_q.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight", dimensions: [256, 2],
            ggmlType: 12, offset: 0
        )
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: Data(repeating: 0, count: 288),
            tensorDataStart: 0
        )
        let result = try model.forward(tokenID: 1, position: 0)
        XCTAssertEqual(result.logits.count, 2)
        XCTAssertEqual(result.logits, [0, 0])
    }
    func testLoadsAndReadsQ3KTokenEmbeddingsWithoutExpandingVocabulary() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_q.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight", dimensions: [256, 2],
            ggmlType: 11, offset: 0
        )
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: Data(repeating: 0, count: 220),
            tensorDataStart: 0
        )
        let result = try model.forward(tokenID: 1, position: 0)
        XCTAssertEqual(result.logits.count, 2)
        XCTAssertEqual(result.logits, [0, 0])
    }


    func testLoadsAndReadsQ6KTokenEmbeddingsWithoutExpandingVocabulary() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": [Float](repeating: 0, count: 512),
            "blk.0.attn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.attn_q.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_k.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_v.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.attn_output.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_norm.weight": [Float](repeating: 1, count: 256),
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 65_536),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 65_536)
        ]
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight", dimensions: [256, 2],
            ggmlType: 14, offset: 0
        )
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: Data(repeating: 0, count: 420),
            tensorDataStart: 0
        )
        let result = try model.forward(tokenID: 1, position: 0)
        XCTAssertEqual(result.logits.count, 2)
        XCTAssertEqual(result.logits, [0, 0])
    }



    func testEnforcesKVCacheByteBudgetBeforeMutatingCache() throws {
        let model = try FreedomLlamaTransformer(
            configuration: configuration(contextLength: 4),
            weights: weights(),
            maximumKVCacheBytes: 16
        )
        let first = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(first.cache.position, 1)
        XCTAssertEqual(first.cache.layers[0].keys.count, 2)

        XCTAssertThrowsError(try model.forward(
            tokenID: 1, position: 1, cache: first.cache
        )) { error in
            XCTAssertEqual(error as? FreedomLlamaError, .resourceLimit)
        }
        XCTAssertEqual(first.cache.position, 1)
        XCTAssertEqual(first.cache.layers[0].keys.count, 2)
        XCTAssertEqual(first.cache.layers[0].values.count, 2)
    }

    func testRejectsNonPositiveKVCacheBudget() throws {
        XCTAssertThrowsError(try FreedomLlamaTransformer(
            configuration: configuration(),
            weights: weights(),
            maximumKVCacheBytes: 0
        )) { error in
            XCTAssertEqual(error as? FreedomLlamaError, .resourceLimit)
        }
    }

    func testCacheSnapshotsRemainSafeWhileForwardAppends() throws {
        let model = try FreedomLlamaTransformer(
            configuration: configuration(contextLength: 8),
            weights: weights()
        )
        let first = try model.forward(tokenID: 0, position: 0)
        let cache = first.cache
        let readers = DispatchGroup()
        let queue = DispatchQueue.global(qos: .userInitiated)
        for _ in 0..<8 {
            readers.enter()
            queue.async {
                for _ in 0..<100 {
                    _ = cache.position
                    _ = cache.layers[0].keys
                    _ = cache.layers[0].values
                }
                readers.leave()
            }
        }
        _ = try model.forward(tokenID: 1, position: 1, cache: cache)
        XCTAssertEqual(readers.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(cache.position, 2)
        XCTAssertEqual(cache.layers[0].keys.count, 4)
    }
}
