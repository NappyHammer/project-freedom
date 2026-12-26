import Foundation

public enum FreedomLlamaError: Error, Equatable {
    case invalidConfiguration
    case missingWeight(String)
    case invalidWeightShape(String)
    case invalidToken
    case invalidPosition
    case invalidCache
    case resourceLimit
}

/// Validated dimensions for the first-party single-token Llama decoder.
public struct FreedomLlamaConfiguration: Equatable, Sendable {
    public let layerCount: Int
    public let contextLength: Int
    public let hiddenSize: Int
    public let intermediateSize: Int
    public let attentionHeads: Int
    public let kvHeads: Int
    public let headDimension: Int
    public let vocabularySize: Int
    public let ropeTheta: Float
    public let rmsNormEpsilon: Float
    public let slidingWindow: Int?

    public init(_ value: GGUFLlamaConfiguration) throws {
        guard value.layerCount > 0, value.layerCount <= 128,
              value.contextLength > 0, value.contextLength <= 1_000_000,
              value.hiddenSize > 0, value.hiddenSize <= 32_768,
              value.intermediateSize > 0, value.intermediateSize <= 32_768,
              value.attentionHeads > 0, value.kvHeads > 0,
              value.attentionHeads % value.kvHeads == 0,
              value.hiddenSize % value.attentionHeads == 0,
              value.headDimension == value.hiddenSize / value.attentionHeads,
              value.headDimension.isMultiple(of: 2),
              value.vocabularySize > 1,
              value.slidingWindow == nil || value.slidingWindow! > 0,
              value.ropeTheta.isFinite, value.ropeTheta > 0,
              value.ropeTheta <= Double(Float.greatestFiniteMagnitude),
              value.rmsNormEpsilon.isFinite, value.rmsNormEpsilon > 0,
              value.rmsNormEpsilon <= Double(Float.greatestFiniteMagnitude) else {
            throw FreedomLlamaError.invalidConfiguration
        }
        self.layerCount = value.layerCount
        self.contextLength = value.contextLength
        self.hiddenSize = value.hiddenSize
        self.intermediateSize = value.intermediateSize
        self.attentionHeads = value.attentionHeads
        self.kvHeads = value.kvHeads
        self.headDimension = value.headDimension
        self.vocabularySize = value.vocabularySize
        self.ropeTheta = Float(value.ropeTheta)
        self.rmsNormEpsilon = Float(value.rmsNormEpsilon)
        self.slidingWindow = value.slidingWindow
    }
}

public final class FreedomLlamaLayerCache: @unchecked Sendable {
    private let stateLock = NSLock()
    private var storedKeys: [Float]
    private var storedValues: [Float]

    /// Snapshot copies are synchronized with cache appends.
    public var keys: [Float] {
        stateLock.lock()
        defer { stateLock.unlock() }
        return storedKeys
    }

    public var values: [Float] {
        stateLock.lock()
        defer { stateLock.unlock() }
        return storedValues
    }

    public init(keys: [Float], values: [Float]) {
        self.storedKeys = keys
        self.storedValues = values
    }

    fileprivate func append(key: [Float], value: [Float]) {
        stateLock.lock()
        defer { stateLock.unlock() }
        storedKeys.append(contentsOf: key)
        storedValues.append(contentsOf: value)
    }

    fileprivate var keyCount: Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return storedKeys.count
    }

    fileprivate var valueCount: Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return storedValues.count
    }

    // Forward holds the parent cache lock for the full read/append transaction;
    // no writer can mutate these arrays while attention reads individual values.
    fileprivate func keyValue(at index: Int) -> Float { storedKeys[index] }
    fileprivate func valueValue(at index: Int) -> Float { storedValues[index] }
}

public final class FreedomLlamaKVCache: @unchecked Sendable {
    private let forwardLock = NSLock()
    private var storedPosition: Int

    /// Number of tokens already processed; also the next position to execute.
    public var position: Int {
        forwardLock.lock()
        defer { forwardLock.unlock() }
        return storedPosition
    }

    public let layers: [FreedomLlamaLayerCache]

    public init(position: Int, layers: [FreedomLlamaLayerCache]) {
        self.storedPosition = position
        self.layers = layers
    }

    fileprivate func lockForForward() { forwardLock.lock() }
    fileprivate func unlockAfterForward() { forwardLock.unlock() }
    fileprivate var positionWhileLocked: Int { storedPosition }

    fileprivate func append(_ entries: [(key: [Float], value: [Float])]) {
        for (index, entry) in entries.enumerated() {
            layers[index].append(key: entry.key, value: entry.value)
        }
        storedPosition += 1
    }
}

public struct FreedomLlamaOutput: Sendable {
    public let logits: [Float]
    public let cache: FreedomLlamaKVCache
}

/// Project Freedom-owned Llama transformer core. Weights are row-major Float32:
/// embeddings [vocabulary, hidden], projections [output, input].
/// GGUF tensor dimensions are reversed by the loader before constructing this core.
public final class FreedomLlamaTransformer: @unchecked Sendable {
    private enum MatrixWeights {
        case float32([Float])
        case q4_0(GGUFTensorDescriptor)
        case q4_1(GGUFTensorDescriptor)
        case q5_0(GGUFTensorDescriptor)
        case q5_1(GGUFTensorDescriptor)
        case iq4nl(GGUFTensorDescriptor)
        case iq4xs(GGUFTensorDescriptor)
        case q8(GGUFTensorDescriptor)
        case q4k(GGUFTensorDescriptor)
        case q5k(GGUFTensorDescriptor)
        case q6k(GGUFTensorDescriptor)
        case q2k(GGUFTensorDescriptor)
        case q3k(GGUFTensorDescriptor)
    }

    private enum EmbeddingWeights {
        case float32([Float])
        case q4_0(GGUFTensorDescriptor)
        case q4_1(GGUFTensorDescriptor)
        case q5_0(GGUFTensorDescriptor)
        case q5_1(GGUFTensorDescriptor)
        case iq4nl(GGUFTensorDescriptor)
        case iq4xs(GGUFTensorDescriptor)
        case q8(GGUFTensorDescriptor)
        case q2k(GGUFTensorDescriptor)
        case q3k(GGUFTensorDescriptor)
        case q4k(GGUFTensorDescriptor)
        case q5k(GGUFTensorDescriptor)
        case q6k(GGUFTensorDescriptor)
    }

    private struct LayerWeights {
        let attentionNorm: [Float]
        let query: MatrixWeights
        let key: MatrixWeights
        let value: MatrixWeights
        let attentionOutput: MatrixWeights
        let ffnNorm: [Float]
        let gate: MatrixWeights
        let up: MatrixWeights
        let down: MatrixWeights
    }

    public let configuration: FreedomLlamaConfiguration
    private let embeddings: EmbeddingWeights
    private let outputNorm: [Float]
    private let output: MatrixWeights
    private let layers: [LayerWeights]
    private let quantizedData: Data?
    private let tensorDataStart: Int
    private let matrixExecutor: (any FreedomMatrixMultiplying)?
    private let maximumKVCacheBytes: Int

    public init(
        configuration: FreedomLlamaConfiguration,
        weights: [String: [Float]],
        maximumWeightElements: Int = 64 * 1024 * 1024,
        maximumKVCacheBytes: Int = 512 * 1024 * 1024,
        matrixExecutor: (any FreedomMatrixMultiplying)? = nil,
        quantizedTensors: [String: GGUFTensorDescriptor] = [:],
        quantizedData: Data? = nil,
        tensorDataStart: Int = 0
    ) throws {
        guard maximumWeightElements > 0, maximumKVCacheBytes > 0 else { throw FreedomLlamaError.resourceLimit }
        self.configuration = configuration
        self.maximumKVCacheBytes = maximumKVCacheBytes
        self.matrixExecutor = matrixExecutor
        self.quantizedData = quantizedData
        self.tensorDataStart = tensorDataStart
        let c = configuration
        let qWidth = c.attentionHeads * c.headDimension
        let kvWidth = c.kvHeads * c.headDimension

        func load(_ name: String, shape: [Int]) throws -> [Float] {
            guard let values = weights[name] else { throw FreedomLlamaError.missingWeight(name) }
            var count = 1
            for dimension in shape {
                guard dimension > 0, count <= maximumWeightElements / dimension else {
                    throw FreedomLlamaError.resourceLimit
                }
                count *= dimension
            }
            guard count <= maximumWeightElements, values.count == count else {
                throw FreedomLlamaError.invalidWeightShape(name)
            }
            guard values.allSatisfy(\.isFinite) else {
                throw FreedomTensorMathError.nonFiniteInput
            }
            return values
        }

        func loadEmbedding(_ name: String, shape: [Int]) throws -> EmbeddingWeights {
            if weights[name] != nil {
                return .float32(try load(name, shape: shape))
            }
            guard let descriptor = quantizedTensors[name],
                  descriptor.dimensions.reversed().elementsEqual(shape),
                  quantizedData != nil,
                  shape.count == 2 else {
                throw FreedomLlamaError.missingWeight(name)
            }
            if descriptor.ggmlType == 2, shape[1].isMultiple(of: 32) {
                return .q4_0(descriptor)
            }
            if descriptor.ggmlType == 3, shape[1].isMultiple(of: 32) {
                return .q4_1(descriptor)
            }
            if descriptor.ggmlType == 6, shape[1].isMultiple(of: 32) {
                return .q5_0(descriptor)
            }
            if descriptor.ggmlType == 7, shape[1].isMultiple(of: 32) {
                return .q5_1(descriptor)
            }
            if descriptor.ggmlType == 20, shape[1].isMultiple(of: 32) {
                return .iq4nl(descriptor)
            }
            if descriptor.ggmlType == 23, shape[1].isMultiple(of: 256) {
                return .iq4xs(descriptor)
            }
            if descriptor.ggmlType == 8, shape[1].isMultiple(of: 32) {
                return .q8(descriptor)
            }
            guard (10...14).contains(descriptor.ggmlType), shape[1].isMultiple(of: 256) else {
                throw FreedomLlamaError.missingWeight(name)
            }
            switch descriptor.ggmlType {
            case 10: return .q2k(descriptor)
            case 11: return .q3k(descriptor)
            case 12: return .q4k(descriptor)
            case 13: return .q5k(descriptor)
            default: return .q6k(descriptor)
            }
        }

        func loadMatrix(_ name: String, shape: [Int]) throws -> MatrixWeights {
            if weights[name] != nil {
                return .float32(try load(name, shape: shape))
            }
            guard let descriptor = quantizedTensors[name],
                  descriptor.dimensions.reversed().elementsEqual(shape),
                  quantizedData != nil,
                  shape.count == 2 else {
                throw FreedomLlamaError.missingWeight(name)
            }
            if descriptor.ggmlType == 23, shape[1].isMultiple(of: 256) {
                return .iq4xs(descriptor)
            }
            if descriptor.ggmlType == 20, shape[1].isMultiple(of: 32) {
                return .iq4nl(descriptor)
            }
            if descriptor.ggmlType == 6, shape[1].isMultiple(of: 32) {
                return .q5_0(descriptor)
            }
            if descriptor.ggmlType == 7, shape[1].isMultiple(of: 32) {
                return .q5_1(descriptor)
            }
            if descriptor.ggmlType == 2, shape[1].isMultiple(of: 32) {
                return .q4_0(descriptor)
            }
            if descriptor.ggmlType == 3, shape[1].isMultiple(of: 32) {
                return .q4_1(descriptor)
            }
            if descriptor.ggmlType == 8, shape[1].isMultiple(of: 32) {
                return .q8(descriptor)
            }
            guard (10...14).contains(descriptor.ggmlType), shape[1].isMultiple(of: 256) else {
                throw FreedomLlamaError.missingWeight(name)
            }
            switch descriptor.ggmlType {
            case 10: return .q2k(descriptor)
            case 11: return .q3k(descriptor)
            case 12: return .q4k(descriptor)
            case 13: return .q5k(descriptor)
            default: return .q6k(descriptor)
            }
        }

        self.embeddings = try loadEmbedding("token_embd.weight", shape: [c.vocabularySize, c.hiddenSize])
        self.outputNorm = try load("output_norm.weight", shape: [c.hiddenSize])
        if weights["output.weight"] != nil || quantizedTensors["output.weight"] != nil {
            self.output = try loadMatrix("output.weight", shape: [c.vocabularySize, c.hiddenSize])
        } else {
            self.output = try loadMatrix("token_embd.weight", shape: [c.vocabularySize, c.hiddenSize])
        }

        var prepared: [LayerWeights] = []
        prepared.reserveCapacity(c.layerCount)
        for index in 0..<c.layerCount {
            let prefix = "blk.\(index)."
            prepared.append(LayerWeights(
                attentionNorm: try load(prefix + "attn_norm.weight", shape: [c.hiddenSize]),
                query: try loadMatrix(prefix + "attn_q.weight", shape: [qWidth, c.hiddenSize]),
                key: try loadMatrix(prefix + "attn_k.weight", shape: [kvWidth, c.hiddenSize]),
                value: try loadMatrix(prefix + "attn_v.weight", shape: [kvWidth, c.hiddenSize]),
                attentionOutput: try loadMatrix(prefix + "attn_output.weight", shape: [c.hiddenSize, qWidth]),
                ffnNorm: try load(prefix + "ffn_norm.weight", shape: [c.hiddenSize]),
                gate: try loadMatrix(prefix + "ffn_gate.weight", shape: [c.intermediateSize, c.hiddenSize]),
                up: try loadMatrix(prefix + "ffn_up.weight", shape: [c.intermediateSize, c.hiddenSize]),
                down: try loadMatrix(prefix + "ffn_down.weight", shape: [c.hiddenSize, c.intermediateSize])
            ))
        }
        self.layers = prepared
    }

    /// Executes one token and returns next-token logits plus a reusable, append-only KV cache.
    public func forward(
        tokenID: Int,
        position: Int,
        cache: FreedomLlamaKVCache? = nil
    ) throws -> FreedomLlamaOutput {
        let c = configuration
        guard tokenID >= 0, tokenID < c.vocabularySize else {
            throw FreedomLlamaError.invalidToken
        }
        guard position >= 0, position < c.contextLength else {
            throw FreedomLlamaError.invalidPosition
        }
        cache?.lockForForward()
        defer { cache?.unlockAfterForward() }
        if let cache {
            guard cache.positionWhileLocked == position, cache.layers.count == c.layerCount else {
                throw FreedomLlamaError.invalidCache
            }
        } else if position != 0 {
            throw FreedomLlamaError.invalidCache
        }

        var hidden: [Float]
        switch embeddings {
        case .float32(let values):
            let hiddenStart = tokenID * c.hiddenSize
            hidden = Array(values[hiddenStart..<(hiddenStart + c.hiddenSize)])
        case .q4_0(let descriptor), .q4_1(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ4MatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .q5_0(let descriptor), .q5_1(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ5MatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .iq4nl(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomIQ4NLMatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .iq4xs(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomIQ4XSMatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .q8(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ8MatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .q4k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ4KMatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .q5k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ5KMatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .q6k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ6KMatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .q2k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ2KMatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        case .q3k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            hidden = try FreedomQ3KMatrixVector.decodeRow(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                row: tokenID, rows: c.vocabularySize, columns: c.hiddenSize
            )
        }
        let kvWidth = c.kvHeads * c.headDimension
        let (layerKVWidth, layerOverflow) = c.layerCount.multipliedReportingOverflow(by: kvWidth)
        let (bothKVWidth, bothOverflow) = layerKVWidth.multipliedReportingOverflow(by: 2)
        let (bytesPerToken, byteOverflow) = bothKVWidth.multipliedReportingOverflow(by: MemoryLayout<Float>.stride)
        guard !layerOverflow, !bothOverflow, !byteOverflow, bytesPerToken > 0,
              position < maximumKVCacheBytes / bytesPerToken else {
            throw FreedomLlamaError.resourceLimit
        }
        let qWidth = c.attentionHeads * c.headDimension
        let nextCache = cache ?? FreedomLlamaKVCache(
            position: 0,
            layers: (0..<c.layerCount).map { _ in
                FreedomLlamaLayerCache(keys: [], values: [])
            }
        )
        var pendingCache: [(key: [Float], value: [Float])] = []
        pendingCache.reserveCapacity(c.layerCount)

        for index in 0..<c.layerCount {
            let layer = layers[index]
            let prior = nextCache.layers[index]
            guard prior.keyCount == position * kvWidth,
                  prior.valueCount == position * kvWidth else {
                throw FreedomLlamaError.invalidCache
            }

            let normalized = try FreedomTensorMath.rmsNorm(hidden, weights: layer.attentionNorm, epsilon: c.rmsNormEpsilon)
            let query = try linear(normalized, weights: layer.query, outputWidth: qWidth)
            let key = try linear(normalized, weights: layer.key, outputWidth: kvWidth)
            let value = try linear(normalized, weights: layer.value, outputWidth: kvWidth)
            let rotatedQuery = try FreedomTensorMath.applyRoPE(
                query, headCount: c.attentionHeads, headDimension: c.headDimension,
                position: position, theta: c.ropeTheta
            )
            let rotatedKey = try FreedomTensorMath.applyRoPE(
                key, headCount: c.kvHeads, headDimension: c.headDimension,
                position: position, theta: c.ropeTheta
            )
            let attended = try Self.groupedQueryAttention(
                query: rotatedQuery,
                prior: prior,
                currentKey: rotatedKey,
                currentValue: value,
                sequenceLength: position + 1,
                windowStart: c.slidingWindow.map { max(0, position - $0 + 1) } ?? 0,
                queryHeads: c.attentionHeads,
                kvHeads: c.kvHeads,
                headDimension: c.headDimension
            )
            let projectedAttention = try linear(
                attended, weights: layer.attentionOutput, outputWidth: c.hiddenSize
            )
            hidden = try FreedomTensorMath.add(hidden, projectedAttention)

            let ffnInput = try FreedomTensorMath.rmsNorm(hidden, weights: layer.ffnNorm, epsilon: c.rmsNormEpsilon)
            let gate = try FreedomTensorMath.silu(
                linear(ffnInput, weights: layer.gate, outputWidth: c.intermediateSize)
            )
            let up = try linear(ffnInput, weights: layer.up, outputWidth: c.intermediateSize)
            let gated = try FreedomTensorMath.multiplyElementwise(gate, up)
            let down = try linear(gated, weights: layer.down, outputWidth: c.hiddenSize)
            hidden = try FreedomTensorMath.add(hidden, down)

            guard position + 1 <= c.contextLength else {
                throw FreedomLlamaError.resourceLimit
            }
            pendingCache.append((key: rotatedKey, value: value))
        }

        let finalHidden = try FreedomTensorMath.rmsNorm(hidden, weights: outputNorm, epsilon: c.rmsNormEpsilon)
        let logits = try linear(finalHidden, weights: output, outputWidth: c.vocabularySize)
        nextCache.append(pendingCache)
        return FreedomLlamaOutput(
            logits: logits,
            cache: nextCache
        )
    }

    private func linear(
        _ input: [Float],
        weights: MatrixWeights,
        outputWidth: Int
    ) throws -> [Float] {
        guard !input.isEmpty, outputWidth > 0,
              input.count <= Int.max / outputWidth else {
            throw FreedomTensorMathError.invalidShape
        }
        switch weights {
        case .q4_0(let descriptor), .q4_1(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            return try FreedomQ4MatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .q5_0(let descriptor), .q5_1(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            return try FreedomQ5MatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .iq4nl(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            return try FreedomIQ4NLMatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .iq4xs(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            return try FreedomIQ4XSMatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .q8(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            return try FreedomQ8MatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .q4k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            if let quantizedExecutor = matrixExecutor as? any FreedomQ4KMatrixVectorExecuting {
                do {
                    if let result = try quantizedExecutor.multiplyQ4K(
                        descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                        input: input, rows: outputWidth, columns: input.count
                    ) {
                        guard result.count == outputWidth, result.allSatisfy(\.isFinite) else {
                            throw FreedomTensorMathError.nonFiniteInput
                        }
                        return result
                    }
                } catch {
                    // A device failure must not make local inference unavailable.
                    // Re-run the same projection through Freedom's CPU reference path.
                }
            }
            return try FreedomQ4KMatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .q2k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            return try FreedomQ2KMatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .q3k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            return try FreedomQ3KMatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .q6k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            if let quantizedExecutor = matrixExecutor as? any FreedomQ6KMatrixVectorExecuting {
                do {
                    if let result = try quantizedExecutor.multiplyQ6K(
                        descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                        input: input, rows: outputWidth, columns: input.count
                    ) {
                        guard result.count == outputWidth, result.allSatisfy(\.isFinite) else {
                            throw FreedomTensorMathError.nonFiniteInput
                        }
                        return result
                    }
                } catch {
                    // Device failures fall back to Freedom's CPU reference implementation.
                }
            }
            return try FreedomQ6KMatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .q5k(let descriptor):
            guard let quantizedData else { throw FreedomLlamaError.missingWeight(descriptor.name) }
            if let quantizedExecutor = matrixExecutor as? any FreedomQ5KMatrixVectorExecuting {
                do {
                    if let result = try quantizedExecutor.multiplyQ5K(
                        descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                        input: input, rows: outputWidth, columns: input.count
                    ) {
                        guard result.count == outputWidth, result.allSatisfy(\.isFinite) else {
                            throw FreedomTensorMathError.nonFiniteInput
                        }
                        return result
                    }
                } catch {
                    // A device failure must not make local inference unavailable.
                    // Re-run the same projection through Freedom's CPU reference path.
                }
            }
            return try FreedomQ5KMatrixVector.multiply(
                descriptor, from: quantizedData, tensorDataStart: tensorDataStart,
                input: input, rows: outputWidth, columns: input.count
            )
        case .float32(let values):
            guard values.count == input.count * outputWidth else {
                throw FreedomTensorMathError.invalidShape
            }
            if let matrixExecutor {
                let result = try matrixExecutor.multiply(
                    lhs: values, rhs: input, rows: outputWidth,
                    inner: input.count, columns: 1
                )
                guard result.count == outputWidth, result.allSatisfy(\.isFinite) else {
                    throw FreedomTensorMathError.nonFiniteInput
                }
                return result
            }
            var result = [Float](repeating: 0, count: outputWidth)
            for row in 0..<outputWidth {
                let base = row * input.count
                var sum: Float = 0
                for column in input.indices { sum += values[base + column] * input[column] }
                guard sum.isFinite else { throw FreedomTensorMathError.nonFiniteInput }
                result[row] = sum
            }
            return result
        }
    }

    private static func groupedQueryAttention(
        query: [Float],
        prior: FreedomLlamaLayerCache,
        currentKey: [Float],
        currentValue: [Float],
        sequenceLength: Int,
        windowStart: Int,
        queryHeads: Int,
        kvHeads: Int,
        headDimension: Int
    ) throws -> [Float] {
        guard sequenceLength > 0, windowStart >= 0, windowStart < sequenceLength,
              queryHeads > 0, kvHeads > 0,
              queryHeads % kvHeads == 0, headDimension > 0,
              query.count == queryHeads * headDimension,
              sequenceLength <= Int.max / (kvHeads * headDimension),
              currentKey.count == kvHeads * headDimension,
              currentValue.count == currentKey.count,
              prior.keys.count == (sequenceLength - 1) * currentKey.count,
              prior.values.count == prior.keys.count else {
            throw FreedomTensorMathError.invalidShape
        }
        try Self.requireFinite(query)
        try Self.requireFinite(currentKey)
        try Self.requireFinite(currentValue)

        let groupSize = queryHeads / kvHeads
        let scale = 1 / sqrt(Float(headDimension))
        var result = [Float](repeating: 0, count: queryHeads * headDimension)
        var scores = [Float](repeating: 0, count: sequenceLength - windowStart)

        for head in 0..<queryHeads {
            let kvHead = head / groupSize
            let queryBase = head * headDimension
            var maximum = -Float.infinity
            for step in windowStart..<sequenceLength {
                let keyBase = (step * kvHeads + kvHead) * headDimension
                var dot: Float = 0
                for dimension in 0..<headDimension {
                    let keyValue = step == sequenceLength - 1
                        ? currentKey[kvHead * headDimension + dimension]
                        : prior.keyValue(at: keyBase + dimension)
                    dot += query[queryBase + dimension] * keyValue
                }
                let score = dot * scale
                guard score.isFinite else { throw FreedomTensorMathError.nonFiniteInput }
                scores[step - windowStart] = score
                maximum = max(maximum, score)
            }
            var denominator: Float = 0
            for scoreIndex in scores.indices {
                scores[scoreIndex] = exp(scores[scoreIndex] - maximum)
                denominator += scores[scoreIndex]
            }
            guard denominator.isFinite, denominator > 0 else {
                throw FreedomTensorMathError.nonFiniteInput
            }
            for step in windowStart..<sequenceLength {
                let probability = scores[step - windowStart] / denominator
                let valueBase = (step * kvHeads + kvHead) * headDimension
                for dimension in 0..<headDimension {
                    let valueValue = step == sequenceLength - 1
                        ? currentValue[kvHead * headDimension + dimension]
                        : prior.valueValue(at: valueBase + dimension)
                    result[queryBase + dimension] += probability * valueValue
                }
            }
        }
        try Self.requireFinite(result)
        return result
    }

    private static func requireFinite(_ values: [Float]) throws {
        guard values.allSatisfy(\.isFinite) else {
            throw FreedomTensorMathError.nonFiniteInput
        }
    }
}
