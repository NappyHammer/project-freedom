import Foundation
#if canImport(Metal)
import Metal
#endif

public enum FreedomLocalInferenceError: Error, Equatable {
    case modelNotLoaded
    case unsupportedModel
    case missingTensor(String)
    case incompatibleTensor(String)
    case decodedWeightsExceedBudget
    case invalidGenerationLimit
}

/// End-to-end local GGUF -> tokenizer -> first-party Llama-compatible generation pipeline.
/// The vault verifies the file fingerprint before it is read. No network or
/// third-party inference runtime is involved.
public actor FreedomLocalLlamaEngine {
    public struct ModelInfo: Equatable, Sendable {
        public let modelId: String
        public let name: String?
        public let architecture: String
        public let contextLength: Int
        public let vocabularySize: Int
        public let tensorCount: Int
        public let decodedWeightElements: Int
    }

    private let maximumModelBytes: Int
    private let maximumDecodedElements: Int
    private let maximumKVCacheBytes: Int
    private var transformer: FreedomLlamaTransformer?
    private var tokenizer: GGUFSentencePieceTokenizer?
    private var loadedModelInfo: ModelInfo?
    private var loadedChatTemplate: String?

    public init(
        maximumModelBytes: Int = 4 * 1024 * 1024 * 1024,
        maximumDecodedElements: Int = 64 * 1024 * 1024,
        maximumKVCacheBytes: Int = 512 * 1024 * 1024
    ) throws {
        guard maximumModelBytes > 0, maximumDecodedElements > 0, maximumKVCacheBytes > 0 else {
            throw FreedomLocalInferenceError.decodedWeightsExceedBudget
        }
        self.maximumModelBytes = maximumModelBytes
        self.maximumDecodedElements = maximumDecodedElements
        self.maximumKVCacheBytes = maximumKVCacheBytes
    }

    public var modelInfo: ModelInfo? { loadedModelInfo }
    public var isLoaded: Bool { transformer != nil && tokenizer != nil }

    public func load(
        manifest: LocalModelManifest,
        from vault: LocalModelVault
    ) async throws -> ModelInfo {
        let verifiedURL = try await vault.modelFileURL(for: manifest)
        let values = try verifiedURL.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard values.isRegularFile == true, let fileSize = values.fileSize,
              fileSize > 0, fileSize <= maximumModelBytes else {
            throw FreedomLocalInferenceError.unsupportedModel
        }
        let data = try Data(contentsOf: verifiedURL, options: .mappedIfSafe)
        let inspection = try GGUFInspector.inspect(data: data)
        guard (inspection.architecture == "llama" || inspection.architecture == "mistral"),
              let llama = inspection.llama,
              inspection.tokenizerModel == "llama",
              inspection.sentencePiece != nil,
              llama.vocabularySize > 1 else {
            throw FreedomLocalInferenceError.unsupportedModel
        }

        let config = try FreedomLlamaConfiguration(llama)
        let plan = Self.tensorPlan(config)
        let descriptors = Dictionary(uniqueKeysWithValues: inspection.tensors.map { ($0.name, $0) })
        var decodedElements = 0
        var weights: [String: [Float]] = [:]
        var quantizedTensors: [String: GGUFTensorDescriptor] = [:]
        weights.reserveCapacity(plan.count)
        quantizedTensors.reserveCapacity(plan.count)

        for (name, shape) in plan {
            guard let descriptor = descriptors[name] else {
                // Tied Llama embeddings may omit output.weight; the transformer
                // reuses token_embd.weight for the logits projection in that case.
                if name == "output.weight", descriptors["token_embd.weight"] != nil {
                    continue
                }
                throw FreedomLocalInferenceError.missingTensor(name)
            }
            guard descriptor.dimensions.reversed().elementsEqual(shape) else {
                throw FreedomLocalInferenceError.incompatibleTensor(name)
            }
            if (descriptor.ggmlType == 2 || descriptor.ggmlType == 3),
               shape.count == 2, shape[1].isMultiple(of: 32) {
                quantizedTensors[name] = descriptor
                continue
            }
            if (descriptor.ggmlType == 6 || descriptor.ggmlType == 7),
               shape.count == 2, shape[1].isMultiple(of: 32) {
                quantizedTensors[name] = descriptor
                continue
            }
            if descriptor.ggmlType == 20, shape.count == 2, shape[1].isMultiple(of: 32) {
                quantizedTensors[name] = descriptor
                continue
            }
            if descriptor.ggmlType == 23, shape.count == 2, shape[1].isMultiple(of: 256) {
                quantizedTensors[name] = descriptor
                continue
            }
            if descriptor.ggmlType == 8, shape.count == 2, shape[1].isMultiple(of: 32) {
                quantizedTensors[name] = descriptor
                continue
            }
            if (10...14).contains(descriptor.ggmlType), shape.count == 2, shape[1].isMultiple(of: 256) {
                quantizedTensors[name] = descriptor
                continue
            }
            var count = 1
            for dimension in shape {
                let (next, overflow) = count.multipliedReportingOverflow(by: dimension)
                guard !overflow else { throw FreedomLocalInferenceError.decodedWeightsExceedBudget }
                count = next
            }
            guard count <= maximumDecodedElements - decodedElements else {
                throw FreedomLocalInferenceError.decodedWeightsExceedBudget
            }
            let decoded = try GGUFTensorDecoder.decode(
                descriptor,
                from: data,
                tensorDataStart: inspection.tensorDataStart,
                maximumElements: min(count, maximumDecodedElements - decodedElements)
            )
            guard decoded.count == count else {
                throw FreedomLocalInferenceError.incompatibleTensor(name)
            }
            decodedElements += count
            weights[name] = decoded
        }

        let nextTokenizer = try GGUFSentencePieceTokenizer(inspection: inspection)
        #if canImport(Metal)
        let matrixExecutor: (any FreedomMatrixMultiplying)? = try? FreedomMetalTensorExecutor(q4kCacheNamespace: manifest.sha256)
        #else
        let matrixExecutor: (any FreedomMatrixMultiplying)? = nil
        #endif
        let nextTransformer = try FreedomLlamaTransformer(
            configuration: config,
            weights: weights,
            maximumWeightElements: maximumDecodedElements,
            maximumKVCacheBytes: maximumKVCacheBytes,
            matrixExecutor: matrixExecutor,
            quantizedTensors: quantizedTensors,
            quantizedData: data,
            tensorDataStart: inspection.tensorDataStart
        )
        let info = ModelInfo(
            modelId: manifest.modelId,
            name: inspection.name,
            architecture: inspection.architecture,
            contextLength: llama.contextLength,
            vocabularySize: llama.vocabularySize,
            tensorCount: inspection.tensors.count,
            decodedWeightElements: decodedElements
        )
        transformer = nextTransformer
        tokenizer = nextTokenizer
        loadedModelInfo = info
        loadedChatTemplate = inspection.chatTemplate
        return info
    }

    /// Greedy autoregressive generation. The caller controls cancellation by
    /// cancelling the task; generation checks cancellation between tokens.
    public func generate(
        prompt: String,
        maximumNewTokens: Int = 128
    ) async throws -> String {
        try await generate(
            prompt: prompt,
            maximumNewTokens: maximumNewTokens,
            additionalStopTokenIDs: []
        )
    }

    private func generate(
        prompt: String,
        maximumNewTokens: Int,
        additionalStopTokenIDs: Set<Int>
    ) async throws -> String {
        guard let transformer, let tokenizer else {
            throw FreedomLocalInferenceError.modelNotLoaded
        }
        guard maximumNewTokens > 0, maximumNewTokens <= 512 else {
            throw FreedomLocalInferenceError.invalidGenerationLimit
        }
        try Task.checkCancellation()
        let maximumPromptBytes = min(transformer.configuration.contextLength * 16, 1_048_576)
        guard prompt.utf8.count <= maximumPromptBytes else {
            throw FreedomLocalInferenceError.invalidGenerationLimit
        }
        let promptTokens = try tokenizer.encode(prompt)
        guard !promptTokens.isEmpty,
              promptTokens.count < transformer.configuration.contextLength else {
            throw FreedomLlamaError.invalidPosition
        }

        var cache: FreedomLlamaKVCache?
        var logits: [Float] = []
        for token in promptTokens {
            try Task.checkCancellation()
            let position = cache?.position ?? 0
            let result = try transformer.forward(tokenID: token, position: position, cache: cache)
            logits = result.logits
            cache = result.cache
        }

        var generated: [Int] = []
        let eos = loadedEOS
        for tokenIndex in 0..<maximumNewTokens {
            try Task.checkCancellation()
            guard let next = Self.greedyToken(from: logits) else {
                throw FreedomTensorMathError.nonFiniteInput
            }
            if next == eos || additionalStopTokenIDs.contains(next) { break }
            generated.append(next)

            // The final requested token needs no follow-up forward pass. Avoid
            // spending KV-cache budget on logits the caller will never consume.
            guard tokenIndex + 1 < maximumNewTokens,
                  let currentCache = cache,
                  currentCache.position < transformer.configuration.contextLength else {
                break
            }
            let result = try transformer.forward(
                tokenID: next,
                position: currentCache.position,
                cache: currentCache
            )
            logits = result.logits
            cache = result.cache
        }
        return try tokenizer.decode(generated)
    }

    /// Formats a bounded conversation using the model's recognized GGUF chat
    /// template when available, then runs the same local greedy inference path.
    public func generate(
        messages: [ChatMessage],
        systemPrompt: String = "You are Project Freedom, a helpful personal AI assistant. Be accurate, clear, and honest about limitations.",
        maximumNewTokens: Int = 160
    ) async throws -> String {
        guard let transformer, let tokenizer else {
            throw FreedomLocalInferenceError.modelNotLoaded
        }
        guard maximumNewTokens > 0, maximumNewTokens <= 512 else {
            throw FreedomLocalInferenceError.invalidGenerationLimit
        }
        try Task.checkCancellation()
        var boundedMessages = Array(messages.suffix(12))
        let contextBytes = transformer.configuration.contextLength.multipliedReportingOverflow(by: 16)
        let maximumPromptBytes = min(contextBytes.overflow ? 1_048_576 : contextBytes.partialValue, 1_048_576)
        func estimatedPromptBytes() -> Int? {
            var total = systemPrompt.utf8.count
            let (withBaseOverhead, baseOverflow) = total.addingReportingOverflow(64)
            guard !baseOverflow else { return nil }
            total = withBaseOverhead
            for message in boundedMessages {
                let (withText, textOverflow) = total.addingReportingOverflow(message.text.utf8.count)
                guard !textOverflow else { return nil }
                let (withRoleOverhead, roleOverflow) = withText.addingReportingOverflow(64)
                guard !roleOverflow else { return nil }
                total = withRoleOverhead
            }
            return total
        }
        func makePrompt() -> String {
            FreedomLlamaChatTemplate.render(
                messages: boundedMessages,
                systemPrompt: systemPrompt,
                template: loadedChatTemplate
            )
        }
        while boundedMessages.count > 1 &&
              (estimatedPromptBytes() ?? Int.max) > maximumPromptBytes {
            boundedMessages.removeFirst()
        }
        guard let estimate = estimatedPromptBytes(), estimate <= maximumPromptBytes else {
            throw FreedomLocalInferenceError.invalidGenerationLimit
        }
        let prompt = makePrompt()
        guard prompt.utf8.count <= maximumPromptBytes else {
            throw FreedomLocalInferenceError.invalidGenerationLimit
        }
        let stopTokenIDs = Set(
            FreedomLlamaChatTemplate.stopTokenSpellings(template: loadedChatTemplate)
                .compactMap { tokenizer.specialTokenID(for: $0) }
        )
        return try await generate(
            prompt: prompt,
            maximumNewTokens: maximumNewTokens,
            additionalStopTokenIDs: stopTokenIDs
        )
    }

    public func unload() {
        transformer = nil
        tokenizer = nil
        loadedModelInfo = nil
        loadedChatTemplate = nil
    }

    private var loadedEOS: Int? {
        // Special-token metadata is retained by the tokenizer's inspection;
        // the engine receives EOS through this accessor once wired below.
        tokenizer?.eosTokenID
    }

    private static func greedyToken(from logits: [Float]) -> Int? {
        guard !logits.isEmpty, logits.allSatisfy(\.isFinite) else { return nil }
        var bestIndex = 0
        var bestValue = logits[0]
        for index in logits.indices.dropFirst() where logits[index] > bestValue {
            bestValue = logits[index]
            bestIndex = index
        }
        return bestIndex
    }

    private static func tensorPlan(_ c: FreedomLlamaConfiguration) -> [(String, [Int])] {
        let qWidth = c.attentionHeads * c.headDimension
        let kvWidth = c.kvHeads * c.headDimension
        var plan: [(String, [Int])] = [
            ("token_embd.weight", [c.vocabularySize, c.hiddenSize]),
            ("output_norm.weight", [c.hiddenSize]),
            ("output.weight", [c.vocabularySize, c.hiddenSize])
        ]
        for layer in 0..<c.layerCount {
            let prefix = "blk.\(layer)."
            plan.append(contentsOf: [
                (prefix + "attn_norm.weight", [c.hiddenSize]),
                (prefix + "attn_q.weight", [qWidth, c.hiddenSize]),
                (prefix + "attn_k.weight", [kvWidth, c.hiddenSize]),
                (prefix + "attn_v.weight", [kvWidth, c.hiddenSize]),
                (prefix + "attn_output.weight", [c.hiddenSize, qWidth]),
                (prefix + "ffn_norm.weight", [c.hiddenSize]),
                (prefix + "ffn_gate.weight", [c.intermediateSize, c.hiddenSize]),
                (prefix + "ffn_up.weight", [c.intermediateSize, c.hiddenSize]),
                (prefix + "ffn_down.weight", [c.hiddenSize, c.intermediateSize])
            ])
        }
        return plan
    }
}
