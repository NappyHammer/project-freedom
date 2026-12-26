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
    private func configuration(contextLength: Int = 8) throws -> FreedomLlamaConfiguration {
        try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1,
            contextLength: contextLength,
            hiddenSize: 4,
            intermediateSize: 8,
            attentionHeads: 2,
            kvHeads: 1,
            headDimension: 2,
            vocabularySize: 4,
            ropeTheta: 10_000
        ))
    }

    func testConfigurationPreservesRMSNormEpsilonAndSlidingWindow() throws {
        let configuration = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1,
            contextLength: 128,
            hiddenSize: 4,
            intermediateSize: 8,
            attentionHeads: 2,
            kvHeads: 1,
            headDimension: 2,
            vocabularySize: 4,
            ropeTheta: 10_000,
            rmsNormEpsilon: 1e-6,
            slidingWindow: 64
        ))
        XCTAssertEqual(configuration.rmsNormEpsilon, 1e-6, accuracy: 1e-9)
        XCTAssertEqual(configuration.slidingWindow, 64)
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






    func testSlidingWindowAttentionIgnoresKeysOutsideConfiguredWindow() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 4, hiddenSize: 4,
            intermediateSize: 4, attentionHeads: 1, kvHeads: 1,
            headDimension: 4, vocabularySize: 2, ropeTheta: 10_000,
            slidingWindow: 1
        ))
        let identity: [Float] = [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1
        ]
        let weights: [String: [Float]] = [
            "token_embd.weight": [1, 0, 0, 0, 0, 1, 0, 0],
            "output_norm.weight": [1, 1, 1, 1],
            "output.weight": [1, 0, 0, 0, 0, 1, 0, 0],
            "blk.0.attn_norm.weight": [1, 1, 1, 1],
            "blk.0.attn_q.weight": identity,
            "blk.0.attn_k.weight": identity,
            "blk.0.attn_v.weight": identity,
            "blk.0.attn_output.weight": identity,
            "blk.0.ffn_norm.weight": [1, 1, 1, 1],
            "blk.0.ffn_gate.weight": [Float](repeating: 0, count: 16),
            "blk.0.ffn_up.weight": [Float](repeating: 0, count: 16),
            "blk.0.ffn_down.weight": [Float](repeating: 0, count: 16)
        ]
        let model = try FreedomLlamaTransformer(configuration: config, weights: weights)
        let cache = FreedomLlamaKVCache(
            position: 0,
            layers: [FreedomLlamaLayerCache(keys: [], values: [])]
        )
        _ = try model.forward(tokenID: 1, position: 0, cache: cache)
        _ = try model.forward(tokenID: 1, position: 1, cache: cache)
        let afterHistory = try model.forward(tokenID: 0, position: 2, cache: cache).logits
        let isolated = try model.forward(tokenID: 0, position: 0).logits
        XCTAssertEqual(afterHistory[0], isolated[0], accuracy: 0.0001)
        XCTAssertEqual(afterHistory[1], isolated[1], accuracy: 0.0001)
    }

    func testUsesCompressedIQ4XSWeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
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
        values.removeValue(forKey: "blk.0.attn_q.weight")
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight", dimensions: [256, 256], ggmlType: 23, offset: 0
        )
        let data = Data(repeating: 0, count: 256 * 136)
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values, matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedIQ4XSWeightsForTokenEmbeddings() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": (0..<512).map { $0 < 256 ? 1 : 0 },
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
        values.removeValue(forKey: "token_embd.weight")
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight", dimensions: [256, 2], ggmlType: 23, offset: 0
        )
        var data = Data()
        for _ in 0..<1 {
            let d = Float16(0.5).bitPattern
            data.append(UInt8(d & 0xff))
            data.append(UInt8(d >> 8))
            data.append(contentsOf: [0xaa, 0xaa])
            data.append(contentsOf: [UInt8](repeating: 0x11, count: 4))
            data.append(contentsOf: [UInt8](repeating: 0x88, count: 128))
        }
        data.append(contentsOf: [UInt8](repeating: 0, count: 136))
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        let output = try model.forward(tokenID: 0, position: 0)
        XCTAssertGreaterThan(output.logits[0], output.logits[1])
    }

    func testUsesCompressedIQ4NLWeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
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
        values.removeValue(forKey: "blk.0.attn_q.weight")
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight", dimensions: [256, 256], ggmlType: 20, offset: 0
        )
        let data = Data(repeating: 0, count: 256 * 8 * 18)
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values, matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedIQ4NLWeightsForTokenEmbeddings() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": (0..<512).map { $0 < 256 ? 1 : 0 },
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
        values.removeValue(forKey: "token_embd.weight")
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight", dimensions: [256, 2], ggmlType: 20, offset: 0
        )
        var data = Data()
        for _ in 0..<8 {
            let scale = Float16(0.5).bitPattern
            data.append(UInt8(scale & 0xff))
            data.append(UInt8(scale >> 8))
            data.append(contentsOf: [UInt8](repeating: 0x88, count: 16))
        }
        for _ in 0..<8 {
            data.append(contentsOf: [UInt8](repeating: 0, count: 18))
        }
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        let output = try model.forward(tokenID: 0, position: 0)
        XCTAssertGreaterThan(output.logits[0], output.logits[1])
    }

    func testUsesCompressedQ5_0WeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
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
        values.removeValue(forKey: "blk.0.attn_q.weight")
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight", dimensions: [256, 256], ggmlType: 6, offset: 0
        )
        let data = Data(repeating: 0, count: 256 * 8 * 22)
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values, matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedQ5_1WeightsForTokenEmbeddings() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": (0..<512).map { $0 < 256 ? 1 : 0 },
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
        values.removeValue(forKey: "token_embd.weight")
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight", dimensions: [256, 2], ggmlType: 7, offset: 0
        )
        var data = Data()
        for _ in 0..<8 {
            data.append(contentsOf: [0, 0, 0, 0x3c, 0, 0, 0, 0])
            data.append(contentsOf: [UInt8](repeating: 0, count: 16))
        }
        for _ in 0..<8 {
            data.append(contentsOf: [UInt8](repeating: 0, count: 24))
        }
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        let output = try model.forward(tokenID: 0, position: 0)
        XCTAssertGreaterThan(output.logits[0], output.logits[1])
    }

    func testUsesCompressedQ4_0WeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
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
        values.removeValue(forKey: "blk.0.attn_q.weight")
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight", dimensions: [256, 256], ggmlType: 2, offset: 0
        )
        let data = Data(repeating: 0, count: 256 * 8 * 18)
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values, matrixExecutor: executor,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        _ = try model.forward(tokenID: 0, position: 0)
        XCTAssertEqual(executor.calls, 7)
    }

    func testUsesCompressedQ4_1WeightsForTokenEmbeddings() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
            "output_norm.weight": [Float](repeating: 1, count: 256),
            "output.weight": (0..<512).map { $0 < 256 ? 1 : 0 },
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
        values.removeValue(forKey: "token_embd.weight")
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight", dimensions: [256, 2], ggmlType: 3, offset: 0
        )
        var data = Data()
        for _ in 0..<8 {
            data.append(contentsOf: [0, 0, 0, 0x3c])
            data.append(contentsOf: [UInt8](repeating: 0, count: 16))
        }
        for _ in 0..<8 {
            data.append(contentsOf: [0, 0, 0, 0])
            data.append(contentsOf: [UInt8](repeating: 0, count: 16))
        }
        let model = try FreedomLlamaTransformer(
            configuration: config, weights: values,
            quantizedTensors: [descriptor.name: descriptor], quantizedData: data, tensorDataStart: 0
        )
        let output = try model.forward(tokenID: 0, position: 0)
        XCTAssertGreaterThan(output.logits[0], output.logits[1])
    }

    func testUsesCompressedQ8WeightsForTransformerProjection() throws {
        let config = try FreedomLlamaConfiguration(GGUFLlamaConfiguration(
            layerCount: 1, contextLength: 2, hiddenSize: 256,
            intermediateSize: 256, attentionHeads: 1, kvHeads: 1,
            headDimension: 256, vocabularySize: 2, ropeTheta: 10_000
        ))
        var values: [String: [Float]] = [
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
        values.removeValue(forKey: "blk.0.attn_q.weight")
        let executor = RecordingMatrixExecutor()
        let descriptor = GGUFTensorDescriptor(
            name: "blk.0.attn_q.weight",
            dimensions: [256, 256],
            ggmlType: 8,
            offset: 0
        )
        let modelData = Data(repeating: 0, count: 256 * 8 * 34)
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

    func testUsesCompressedQ8WeightsForTokenEmbeddings() throws {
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
        values["output.weight"] = (0..<512).map { $0 < 256 ? 1 : 0 }
        let descriptor = GGUFTensorDescriptor(
            name: "token_embd.weight",
            dimensions: [256, 2],
            ggmlType: 8,
            offset: 0
        )
        var modelData = Data()
        let scale = Float16(1).bitPattern
        for _ in 0..<8 {
            modelData.append(UInt8(scale & 0xff))
            modelData.append(UInt8(scale >> 8))
            modelData.append(contentsOf: [UInt8](repeating: 1, count: 32))
        }
        for _ in 0..<8 {
            modelData.append(UInt8(scale & 0xff))
            modelData.append(UInt8(scale >> 8))
            modelData.append(contentsOf: [UInt8](repeating: 0, count: 32))
        }
        let model = try FreedomLlamaTransformer(
            configuration: config,
            weights: values,
            quantizedTensors: [descriptor.name: descriptor],
            quantizedData: modelData,
            tensorDataStart: 0
        )
        let output = try model.forward(tokenID: 0, position: 0)
        XCTAssertGreaterThan(output.logits[0], output.logits[1])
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
