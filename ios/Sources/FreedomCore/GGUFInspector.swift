import Foundation

public enum GGUFInspectionError: Error, Equatable {
    case invalidMagic
    case unsupportedVersion
    case truncatedFile
    case invalidMetadata
    case invalidTensorIndex
    case unsupportedArchitecture
    case incompleteLlamaConfiguration
}

public struct GGUFLlamaConfiguration: Equatable, Sendable {
    public let layerCount: Int
    public let contextLength: Int
    public let hiddenSize: Int
    public let intermediateSize: Int
    public let attentionHeads: Int
    public let kvHeads: Int
    public let headDimension: Int
    public let vocabularySize: Int
    public let ropeTheta: Double
    public let rmsNormEpsilon: Double
    public let slidingWindow: Int?

    public init(
        layerCount: Int,
        contextLength: Int,
        hiddenSize: Int,
        intermediateSize: Int,
        attentionHeads: Int,
        kvHeads: Int,
        headDimension: Int,
        vocabularySize: Int,
        ropeTheta: Double,
        rmsNormEpsilon: Double = 1e-5,
        slidingWindow: Int? = nil
    ) {
        self.layerCount = layerCount
        self.contextLength = contextLength
        self.hiddenSize = hiddenSize
        self.intermediateSize = intermediateSize
        self.attentionHeads = attentionHeads
        self.kvHeads = kvHeads
        self.headDimension = headDimension
        self.vocabularySize = vocabularySize
        self.ropeTheta = ropeTheta
        self.rmsNormEpsilon = rmsNormEpsilon
        self.slidingWindow = slidingWindow
    }
}

public struct GGUFSentencePieceVocabulary: Equatable, Sendable {
    public let tokens: [String]
    public let scores: [Float]
    public let tokenTypes: [Int]
    public let bosTokenId: Int?
    public let eosTokenId: Int?
    public let unknownTokenId: Int?
    public let addBosToken: Bool
}

public struct GGUFTensorDescriptor: Equatable, Sendable {
    public let name: String
    public let dimensions: [Int]
    public let ggmlType: UInt32
    public let offset: Int
}

public struct GGUFModelInspection: Equatable, Sendable {
    public let version: UInt32
    public let architecture: String
    public let name: String?
    public let chatTemplate: String?
    public let alignment: Int
    public let tokenizerModel: String?
    public let vocabularySize: Int?
    public let sentencePiece: GGUFSentencePieceVocabulary?
    public let llama: GGUFLlamaConfiguration?
    public let tensorDataStart: Int
    public let tensors: [GGUFTensorDescriptor]
}

private enum GGUFValue {
    case string(String)
    case integer(Int64)
    case unsigned(UInt64)
    case floating(Double)
    case boolean(Bool)
    case arrayCount(Int)
    case strings([String])
    case floats([Double])
    case integers([Int64])
}

fileprivate struct GGUFReader {
    private static let maximumArrayElements = 1_000_000
    private static let maximumTotalArrayElements = 2_000_000

    let data: Data
    var offset = 0
    private var metadataArrayElementCount = 0

    fileprivate init(data: Data) {
        self.data = data
    }

    mutating func require(_ count: Int) throws {
        guard count >= 0, offset >= 0, count <= data.count - offset else {
            throw GGUFInspectionError.truncatedFile
        }
    }

    mutating func readUInt8() throws -> UInt8 {
        try require(1)
        defer { offset += 1 }
        return data[offset]
    }

    mutating func readUInt16() throws -> UInt16 {
        let a = UInt16(try readUInt8())
        let b = UInt16(try readUInt8())
        return a | (b << 8)
    }

    mutating func readUInt32() throws -> UInt32 {
        let a = UInt32(try readUInt16())
        let b = UInt32(try readUInt16())
        return a | (b << 16)
    }

    mutating func readUInt64() throws -> UInt64 {
        let a = UInt64(try readUInt32())
        let b = UInt64(try readUInt32())
        return a | (b << 32)
    }

    mutating func readString() throws -> String {
        let length = try readUInt64()
        guard length <= 1_048_576, length <= UInt64(Int.max) else {
            throw GGUFInspectionError.invalidMetadata
        }
        let count = Int(length)
        try require(count)
        let bytes = data.subdata(in: offset..<(offset + count))
        offset += count
        guard let value = String(data: bytes, encoding: .utf8) else {
            throw GGUFInspectionError.invalidMetadata
        }
        return value
    }

    mutating func readScalar(_ type: UInt32) throws -> GGUFValue {
        switch type {
        case 0: return .unsigned(UInt64(try readUInt8()))
        case 1: return .integer(Int64(Int8(bitPattern: try readUInt8())))
        case 2: return .unsigned(UInt64(try readUInt16()))
        case 3: return .integer(Int64(Int16(bitPattern: try readUInt16())))
        case 4: return .unsigned(UInt64(try readUInt32()))
        case 5: return .integer(Int64(Int32(bitPattern: try readUInt32())))
        case 6:
            let value = Float(bitPattern: try readUInt32())
            guard value.isFinite else { throw GGUFInspectionError.invalidMetadata }
            return .floating(Double(value))
        case 7:
            let value = try readUInt8()
            guard value <= 1 else { throw GGUFInspectionError.invalidMetadata }
            return .boolean(value == 1)
        case 8: return .string(try readString())
        case 10: return .unsigned(try readUInt64())
        case 11: return .integer(Int64(bitPattern: try readUInt64()))
        case 12:
            let bits = try readUInt64()
            let value = Double(bitPattern: bits)
            guard value.isFinite else { throw GGUFInspectionError.invalidMetadata }
            return .floating(value)
        default: throw GGUFInspectionError.invalidMetadata
        }
    }

    mutating func readValue(_ type: UInt32) throws -> GGUFValue {
        guard type == 9 else { return try readScalar(type) }
        let elementType = try readUInt32()
        let count = try readUInt64()
        guard count <= UInt64(Self.maximumArrayElements),
              count <= UInt64(Self.maximumTotalArrayElements - metadataArrayElementCount),
              elementType != 9 else {
            throw GGUFInspectionError.invalidMetadata
        }
        metadataArrayElementCount += Int(count)
        if elementType == 8 {
            var values: [String] = []
            values.reserveCapacity(Int(count))
            for _ in 0..<Int(count) {
                guard case let .string(value) = try readScalar(elementType) else {
                    throw GGUFInspectionError.invalidMetadata
                }
                values.append(value)
            }
            return .strings(values)
        }
        if elementType == 6 {
            var values: [Double] = []
            values.reserveCapacity(Int(count))
            for _ in 0..<Int(count) {
                guard case let .floating(value) = try readScalar(elementType) else {
                    throw GGUFInspectionError.invalidMetadata
                }
                values.append(value)
            }
            return .floats(values)
        }
        if [0, 1, 2, 3, 4, 5, 10, 11].contains(elementType) {
            var values: [Int64] = []
            values.reserveCapacity(Int(count))
            for _ in 0..<Int(count) {
                let scalar = try readScalar(elementType)
                switch scalar {
                case .integer(let value): values.append(value)
                case .unsigned(let value):
                    guard value <= UInt64(Int64.max) else { throw GGUFInspectionError.invalidMetadata }
                    values.append(Int64(value))
                default: throw GGUFInspectionError.invalidMetadata
                }
            }
            return .integers(values)
        }
        for _ in 0..<Int(count) { _ = try readScalar(elementType) }
        return .arrayCount(Int(count))
    }
}

public enum GGUFInspector {
    private static let magic: UInt32 = 0x46554747
    private static let maximumMetadataEntries = 100_000
    private static let maximumTensors = 100_000
    private static let maximumDimensions = 8

    public static func inspect(fileURL: URL, maximumFileBytes: Int = 4 * 1024 * 1024 * 1024) throws -> GGUFModelInspection {
        guard fileURL.isFileURL else { throw GGUFInspectionError.truncatedFile }
        let data = try Data(contentsOf: fileURL, options: .mappedIfSafe)
        guard data.count <= maximumFileBytes else { throw GGUFInspectionError.truncatedFile }
        return try inspect(data: data)
    }

    public static func inspect(data: Data) throws -> GGUFModelInspection {
        guard data.count >= 24 else { throw GGUFInspectionError.truncatedFile }
        var reader = GGUFReader(data: data)
        guard try reader.readUInt32() == magic else { throw GGUFInspectionError.invalidMagic }
        let version = try reader.readUInt32()
        guard version == 3 else { throw GGUFInspectionError.unsupportedVersion }
        let tensorCountRaw = try reader.readUInt64()
        let metadataCountRaw = try reader.readUInt64()
        guard tensorCountRaw > 0, tensorCountRaw <= UInt64(maximumTensors),
              metadataCountRaw <= UInt64(maximumMetadataEntries) else {
            throw GGUFInspectionError.invalidMetadata
        }

        var metadata: [String: GGUFValue] = [:]
        for _ in 0..<Int(metadataCountRaw) {
            let key = try reader.readString()
            let type = try reader.readUInt32()
            guard metadata.index(forKey: key) == nil else { throw GGUFInspectionError.invalidMetadata }
            metadata[key] = try reader.readValue(type)
        }

        guard case let .string(architecture)? = metadata["general.architecture"],
              !architecture.isEmpty,
              architecture.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil else {
            throw GGUFInspectionError.invalidMetadata
        }
        let name: String?
        if case let .string(value)? = metadata["general.name"] { name = value } else { name = nil }
        let tokenizerModel: String?
        if case let .string(value)? = metadata["tokenizer.ggml.model"] { tokenizerModel = value } else { tokenizerModel = nil }
        let chatTemplate: String?
        if case let .string(value)? = metadata["tokenizer.chat_template"], !value.isEmpty {
            chatTemplate = value
        } else {
            chatTemplate = nil
        }
        let vocabularySize: Int?
        if case let .strings(tokens)? = metadata["tokenizer.ggml.tokens"] {
            guard tokens.count >= 2, tokens.allSatisfy({ !$0.isEmpty }) else {
                throw GGUFInspectionError.invalidMetadata
            }
            vocabularySize = tokens.count
        } else if case let .arrayCount(count)? = metadata["tokenizer.ggml.tokens"] {
            guard count >= 2 else { throw GGUFInspectionError.invalidMetadata }
            vocabularySize = count
        } else {
            vocabularySize = nil
        }

        let sentencePiece: GGUFSentencePieceVocabulary?
        if tokenizerModel == "llama" {
            guard case let .strings(tokens)? = metadata["tokenizer.ggml.tokens"],
                  case let .floats(scores)? = metadata["tokenizer.ggml.scores"],
                  case let .integers(rawTypes)? = metadata["tokenizer.ggml.token_type"],
                  tokens.count == scores.count,
                  tokens.count == rawTypes.count,
                  scores.allSatisfy({
                      $0.isFinite && abs($0) <= Double(Float.greatestFiniteMagnitude)
                  }),
                  rawTypes.allSatisfy({ (0...6).contains($0) }) else {
                throw GGUFInspectionError.invalidMetadata
            }
            let bos = try positiveOrZeroInteger(metadata["tokenizer.ggml.bos_token_id"])
            let eos = try positiveOrZeroInteger(metadata["tokenizer.ggml.eos_token_id"])
            let unknown = try positiveOrZeroInteger(metadata["tokenizer.ggml.unknown_token_id"])
                ?? positiveOrZeroInteger(metadata["tokenizer.ggml.unk_token_id"])
            for id in [bos, eos, unknown].compactMap({ $0 }) where id >= tokens.count {
                throw GGUFInspectionError.invalidMetadata
            }
            let addBos: Bool
            if case let .boolean(value)? = metadata["tokenizer.ggml.add_bos_token"] {
                addBos = value
            } else {
                addBos = false
            }
            sentencePiece = GGUFSentencePieceVocabulary(
                tokens: tokens,
                scores: scores.map(Float.init),
                tokenTypes: rawTypes.map(Int.init),
                bosTokenId: bos,
                eosTokenId: eos,
                unknownTokenId: unknown,
                addBosToken: addBos
            )
        } else {
            sentencePiece = nil
        }

        let alignment = try positiveInteger(metadata["general.alignment"]) ?? 32
        guard alignment <= 4096, alignment.nonzeroBitCount == 1 else {
            throw GGUFInspectionError.invalidMetadata
        }

        var tensors: [GGUFTensorDescriptor] = []
        tensors.reserveCapacity(Int(tensorCountRaw))
        var names = Set<String>()
        for _ in 0..<Int(tensorCountRaw) {
            let tensorName = try reader.readString()
            let dimensionCount = try reader.readUInt32()
            guard !tensorName.isEmpty, names.insert(tensorName).inserted,
                  dimensionCount > 0, dimensionCount <= maximumDimensions else {
                throw GGUFInspectionError.invalidTensorIndex
            }
            var dimensions: [Int] = []
            for _ in 0..<Int(dimensionCount) {
                let dimension = try reader.readUInt64()
                guard dimension > 0, dimension <= UInt64(Int.max) else {
                    throw GGUFInspectionError.invalidTensorIndex
                }
                dimensions.append(Int(dimension))
            }
            let type = try reader.readUInt32()
            let offset = try reader.readUInt64()
            guard offset <= UInt64(Int.max) else { throw GGUFInspectionError.invalidTensorIndex }
            tensors.append(GGUFTensorDescriptor(
                name: tensorName,
                dimensions: dimensions,
                ggmlType: type,
                offset: Int(offset)
            ))
        }

        let dataStart = try aligned(reader.offset, to: alignment)
        guard dataStart <= data.count else { throw GGUFInspectionError.invalidTensorIndex }
        let tensorsByOffset = tensors.sorted { $0.offset < $1.offset }
        var previousOffset = -1
        for (index, tensor) in tensorsByOffset.enumerated() {
            guard tensor.offset % alignment == 0,
                  tensor.offset > previousOffset,
                  tensor.offset <= data.count - dataStart else {
                throw GGUFInspectionError.invalidTensorIndex
            }
            if let payloadLength = try knownTensorPayloadLength(tensor) {
                let availableBytes: Int
                if index + 1 < tensorsByOffset.count {
                    availableBytes = tensorsByOffset[index + 1].offset - tensor.offset
                } else {
                    availableBytes = data.count - dataStart - tensor.offset
                }
                guard availableBytes >= 0, payloadLength <= availableBytes else {
                    throw GGUFInspectionError.invalidTensorIndex
                }
            }
            previousOffset = tensor.offset
        }

        let llama: GGUFLlamaConfiguration?
        if architecture == "llama" || architecture == "mistral" {
            let prefix = architecture
            let keys = [
                "\(prefix).block_count", "\(prefix).context_length", "\(prefix).embedding_length",
                "\(prefix).feed_forward_length", "\(prefix).attention.head_count",
                "\(prefix).attention.head_count_kv"
            ]
            let present = keys.filter { metadata[$0] != nil }
            if !present.isEmpty && present.count != keys.count {
                throw GGUFInspectionError.incompleteLlamaConfiguration
            }
            if present.count == keys.count {
                guard let layerCount = try positiveInteger(metadata[keys[0]]),
                      let contextLength = try positiveInteger(metadata[keys[1]]),
                      let hiddenSize = try positiveInteger(metadata[keys[2]]),
                      let intermediateSize = try positiveInteger(metadata[keys[3]]),
                      let attentionHeads = try positiveInteger(metadata[keys[4]]),
                      let kvHeads = try positiveInteger(metadata[keys[5]]),
                      let vocabularySize,
                      hiddenSize % attentionHeads == 0,
                      attentionHeads % kvHeads == 0,
                      (hiddenSize / attentionHeads) % 2 == 0 else {
                    throw GGUFInspectionError.incompleteLlamaConfiguration
                }
                let ropeTheta = try numericValue(metadata["\(prefix).rope.freq_base"]) ?? 10_000
                let rmsNormEpsilon = try numericValue(
                    metadata["\(prefix).attention.layer_norm_rms_epsilon"]
                ) ?? 1e-5
                let slidingWindowKey = "\(prefix).attention.sliding_window"
                let slidingWindow = try positiveInteger(metadata[slidingWindowKey])
                if metadata[slidingWindowKey] != nil && slidingWindow == nil {
                    throw GGUFInspectionError.incompleteLlamaConfiguration
                }
                guard ropeTheta.isFinite, ropeTheta > 0,
                      rmsNormEpsilon.isFinite, rmsNormEpsilon > 0,
                      rmsNormEpsilon <= Double(Float.greatestFiniteMagnitude) else {
                    throw GGUFInspectionError.incompleteLlamaConfiguration
                }
                llama = GGUFLlamaConfiguration(
                    layerCount: layerCount,
                    contextLength: contextLength,
                    hiddenSize: hiddenSize,
                    intermediateSize: intermediateSize,
                    attentionHeads: attentionHeads,
                    kvHeads: kvHeads,
                    headDimension: hiddenSize / attentionHeads,
                    vocabularySize: vocabularySize,
                    ropeTheta: ropeTheta,
                    rmsNormEpsilon: rmsNormEpsilon,
                    slidingWindow: slidingWindow
                )
            } else {
                llama = nil
            }
        } else {
            llama = nil
        }

        return GGUFModelInspection(
            version: version,
            architecture: architecture,
            name: name,
            chatTemplate: chatTemplate,
            alignment: alignment,
            tokenizerModel: tokenizerModel,
            vocabularySize: vocabularySize,
            sentencePiece: sentencePiece,
            llama: llama,
            tensorDataStart: dataStart,
            tensors: tensors
        )
    }

    private static func positiveInteger(_ value: GGUFValue?) throws -> Int? {
        guard let value else { return nil }
        let integer: UInt64
        switch value {
        case .unsigned(let number): integer = number
        case .integer(let number):
            guard number > 0 else { throw GGUFInspectionError.invalidMetadata }
            integer = UInt64(number)
        default: throw GGUFInspectionError.invalidMetadata
        }
        guard integer > 0, integer <= UInt64(Int.max) else {
            throw GGUFInspectionError.invalidMetadata
        }
        return Int(integer)
    }

    private static func positiveOrZeroInteger(_ value: GGUFValue?) throws -> Int? {
        guard let value else { return nil }
        let integer: UInt64
        switch value {
        case .unsigned(let number): integer = number
        case .integer(let number):
            guard number >= 0 else { throw GGUFInspectionError.invalidMetadata }
            integer = UInt64(number)
        default: throw GGUFInspectionError.invalidMetadata
        }
        guard integer <= UInt64(Int.max) else { throw GGUFInspectionError.invalidMetadata }
        return Int(integer)
    }

    private static func numericValue(_ value: GGUFValue?) throws -> Double? {
        guard let value else { return nil }
        switch value {
        case .floating(let number): return number
        case .integer(let number): return Double(number)
        case .unsigned(let number): return Double(number)
        default: throw GGUFInspectionError.invalidMetadata
        }
    }

    private static func knownTensorPayloadLength(_ tensor: GGUFTensorDescriptor) throws -> Int? {
        var elementCount = 1
        for dimension in tensor.dimensions {
            let (next, overflow) = elementCount.multipliedReportingOverflow(by: dimension)
            guard !overflow else { throw GGUFInspectionError.invalidTensorIndex }
            elementCount = next
        }
        switch tensor.ggmlType {
        case 0:
            let (bytes, overflow) = elementCount.multipliedReportingOverflow(by: 4)
            guard !overflow else { throw GGUFInspectionError.invalidTensorIndex }
            return bytes
        case 1:
            let (bytes, overflow) = elementCount.multipliedReportingOverflow(by: 2)
            guard !overflow else { throw GGUFInspectionError.invalidTensorIndex }
            return bytes
        case 30:
            let (bytes, overflow) = elementCount.multipliedReportingOverflow(by: 2)
            guard !overflow else { throw GGUFInspectionError.invalidTensorIndex }
            return bytes
        case 10, 11:
            guard elementCount % 256 == 0 else { throw GGUFInspectionError.invalidTensorIndex }
            let blockBytes = tensor.ggmlType == 10 ? 84 : 110
            let (bytes, overflow) = (elementCount / 256).multipliedReportingOverflow(by: blockBytes)
            guard !overflow else { throw GGUFInspectionError.invalidTensorIndex }
            return bytes
        case 12, 13, 14, 23:
            guard elementCount % 256 == 0 else { throw GGUFInspectionError.invalidTensorIndex }
            let blockBytes: Int
            switch tensor.ggmlType {
            case 12: blockBytes = 144
            case 13: blockBytes = 176
            case 14: blockBytes = 210
            default: blockBytes = 136
            }
            let (bytes, overflow) = (elementCount / 256).multipliedReportingOverflow(by: blockBytes)
            guard !overflow else { throw GGUFInspectionError.invalidTensorIndex }
            return bytes
        case 2, 3, 6, 7, 8, 20:
            guard elementCount % 32 == 0 else { throw GGUFInspectionError.invalidTensorIndex }
            let blockBytes: Int
            switch tensor.ggmlType {
            case 2: blockBytes = 18
            case 3: blockBytes = 20
            case 6: blockBytes = 22
            case 7: blockBytes = 24
            case 20: blockBytes = 18
            default: blockBytes = 34
            }
            let (bytes, overflow) = (elementCount / 32).multipliedReportingOverflow(by: blockBytes)
            guard !overflow else { throw GGUFInspectionError.invalidTensorIndex }
            return bytes
        default:
            return nil
        }
    }

    private static func aligned(_ value: Int, to alignment: Int) throws -> Int {
        let remainder = value % alignment
        guard remainder == 0 || value <= Int.max - (alignment - remainder) else {
            throw GGUFInspectionError.invalidTensorIndex
        }
        return remainder == 0 ? value : value + alignment - remainder
    }
}
