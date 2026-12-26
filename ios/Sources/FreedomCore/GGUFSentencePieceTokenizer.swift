import Foundation

public enum GGUFSentencePieceError: Error, Equatable {
    case unsupportedVocabulary
    case invalidInput
    case invalidTokenID
    case unsegmentableInput
}

/// Project Freedom-owned SentencePiece unigram tokenizer for GGUF Llama vocabularies.
/// The tokenizer uses GGUF token scores with Viterbi segmentation and local byte fallback.
public final class GGUFSentencePieceTokenizer: @unchecked Sendable {
    private final class Node {
        var children: [UInt32: Node] = [:]
        var tokenID: Int?
    }

    private struct Path {
        let score: Double
        let previous: Int
        let tokenIDs: [Int]
    }

    private let root: Node
    private let tokens: [String]
    private let scores: [Float]
    private let tokenTypes: [Int]
    private let byteTokenIDs: [UInt8: Int]
    private let specialTokenIDs: [String: Int]
    private let bosTokenID: Int?
    public let eosTokenID: Int?
    private let unknownTokenID: Int?
    private let addBosToken: Bool

    public init(inspection: GGUFModelInspection) throws {
        guard inspection.architecture == "llama",
              inspection.tokenizerModel == "llama",
              let vocabulary = inspection.sentencePiece,
              vocabulary.tokens.count >= 2,
              vocabulary.tokens.count == vocabulary.scores.count,
              vocabulary.tokens.count == vocabulary.tokenTypes.count else {
            throw GGUFSentencePieceError.unsupportedVocabulary
        }
        self.tokens = vocabulary.tokens
        self.scores = vocabulary.scores
        self.tokenTypes = vocabulary.tokenTypes
        self.bosTokenID = vocabulary.bosTokenId
        self.eosTokenID = vocabulary.eosTokenId
        self.unknownTokenID = vocabulary.unknownTokenId
        self.addBosToken = vocabulary.addBosToken

        let trieRoot = Node()
        var bytes: [UInt8: Int] = [:]
        var specialTokens: [String: Int] = [:]
        for id in vocabulary.tokens.indices {
            let type = vocabulary.tokenTypes[id]
            let token = vocabulary.tokens[id]
            if type == 6 {
                if token.hasPrefix("<0x"), token.hasSuffix(">"),
                   token.count == 6,
                   let byte = UInt8(token.dropFirst(3).dropLast(), radix: 16) {
                    bytes[byte] = id
                }
                continue
            }
            if (type == 3 || type == 5), !token.isEmpty {
                specialTokens[token] = min(specialTokens[token] ?? id, id)
                continue
            }
            if (type == 1 || type == 4), !token.isEmpty {
                Self.insert(token, id: id, into: trieRoot)
            }
        }
        self.root = trieRoot
        self.byteTokenIDs = bytes
        self.specialTokenIDs = specialTokens
    }

    private static func insert(_ token: String, id: Int, into root: Node) {
        var node = root
        for scalar in token.unicodeScalars {
            if node.children[scalar.value] == nil {
                node.children[scalar.value] = Node()
            }
            node = node.children[scalar.value]!
        }
        if node.tokenID == nil || id < node.tokenID! {
            node.tokenID = id
        }
    }

    /// Encodes text into vocabulary IDs. Embedded special-token spellings are
    /// emitted as their dedicated IDs; ordinary text uses scored unigram segmentation.
    public func encode(_ text: String) throws -> [Int] {
        guard !text.isEmpty else { throw GGUFSentencePieceError.invalidInput }
        if specialTokenIDs.keys.contains(where: { text.contains($0) }) {
            return try encodeFormattedPrompt(text)
        }
        let encoded = try encodeText(text, addDummyPrefix: true, addBOS: true)
        guard !encoded.isEmpty else { throw GGUFSentencePieceError.invalidInput }
        return encoded
    }

    /// Encodes a rendered chat prompt while preserving special-token boundaries.
    public func encodeFormattedPrompt(_ text: String) throws -> [Int] {
        guard !text.isEmpty else { throw GGUFSentencePieceError.invalidInput }
        let orderedSpecialTokens = specialTokenIDs.keys.sorted {
            $0.unicodeScalars.count > $1.unicodeScalars.count
        }
        var output: [Int] = []
        var cursor = text.startIndex
        var segmentStart = cursor

        while cursor < text.endIndex {
            let remainder = text[cursor...]
            if let special = orderedSpecialTokens.first(where: { remainder.hasPrefix($0) }) {
                if segmentStart < cursor {
                    output.append(contentsOf: try encodeText(
                        String(text[segmentStart..<cursor]),
                        addDummyPrefix: false,
                        addBOS: false
                    ))
                }
                if let tokenID = specialTokenIDs[special] {
                    output.append(tokenID)
                }
                cursor = text.index(cursor, offsetBy: special.count)
                segmentStart = cursor
            } else {
                cursor = text.index(after: cursor)
            }
        }
        if segmentStart < text.endIndex {
            output.append(contentsOf: try encodeText(
                String(text[segmentStart..<text.endIndex]),
                addDummyPrefix: false,
                addBOS: false
            ))
        }
        if addBosToken, let bosTokenID, output.first != bosTokenID {
            output.insert(bosTokenID, at: 0)
        }
        guard !output.isEmpty else { throw GGUFSentencePieceError.invalidInput }
        return output
    }

    private func encodeText(
        _ text: String,
        addDummyPrefix: Bool,
        addBOS: Bool
    ) throws -> [Int] {
        let normalizedText = text.precomposedStringWithCompatibilityMapping
        let words = normalizedText.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !words.isEmpty else { return [] }
        var normalized = words.joined(separator: "▁")
        if addDummyPrefix || normalizedText.first?.isWhitespace == true {
            normalized = "▁" + normalized
        }
        if normalizedText.last?.isWhitespace == true {
            normalized += "▁"
        }
        let scalars = normalized.unicodeScalars.map(\.value)
        var best = [Path?](repeating: nil, count: scalars.count + 1)
        best[0] = Path(score: 0, previous: -1, tokenIDs: [])
        let fallbackScore = -1000.0

        for position in scalars.indices {
            guard let state = best[position] else { continue }
            var node = root
            var matchCount = 0
            var end = position
            while end < scalars.count, let next = node.children[scalars[end]] {
                node = next
                if let id = node.tokenID {
                    matchCount += 1
                    update(
                        best: &best,
                        end: end + 1,
                        candidate: Path(
                            score: state.score + Double(scores[id]),
                            previous: position,
                            tokenIDs: [id]
                        )
                    )
                }
                end += 1
            }

            if matchCount == 0 {
                let scalarString = String(UnicodeScalar(scalars[position])!)
                let utf8 = Array(scalarString.utf8)
                if utf8.allSatisfy({ byteTokenIDs[$0] != nil }) {
                    let ids = utf8.compactMap { byteTokenIDs[$0] }
                    update(
                        best: &best,
                        end: position + 1,
                        candidate: Path(
                            score: state.score + fallbackScore * Double(ids.count),
                            previous: position,
                            tokenIDs: ids
                        )
                    )
                } else if let unknownTokenID {
                    update(
                        best: &best,
                        end: position + 1,
                        candidate: Path(
                            score: state.score + fallbackScore,
                            previous: position,
                            tokenIDs: [unknownTokenID]
                        )
                    )
                } else {
                    throw GGUFSentencePieceError.unsegmentableInput
                }
            }
        }

        guard best[scalars.count] != nil else {
            throw GGUFSentencePieceError.unsegmentableInput
        }
        var output: [Int] = []
        var cursor = scalars.count
        while cursor > 0 {
            guard let path = best[cursor], path.previous >= 0 else {
                throw GGUFSentencePieceError.unsegmentableInput
            }
            output.insert(contentsOf: path.tokenIDs, at: 0)
            cursor = path.previous
        }
        if addBOS, addBosToken, let bosTokenID {
            output.insert(bosTokenID, at: 0)
        }
        return output
    }

    private func update(best: inout [Path?], end: Int, candidate: Path) {
        guard end > 0, end < best.count else { return }
        if let current = best[end] {
            if candidate.score < current.score { return }
            if candidate.score == current.score,
               (candidate.tokenIDs.first ?? Int.max) >= (current.tokenIDs.first ?? Int.max) {
                return
            }
        }
        best[end] = candidate
    }

    public func specialTokenID(for spelling: String) -> Int? {
        specialTokenIDs[spelling]
    }

    /// Decodes token IDs, including UTF-8 byte fallback, into user-visible text.
    public func decode(_ tokenIDs: [Int]) throws -> String {
        guard tokenIDs.allSatisfy({ tokens.indices.contains($0) }) else {
            throw GGUFSentencePieceError.invalidTokenID
        }
        var output = ""
        var byteBuffer: [UInt8] = []

        func flushBytes() {
            if !byteBuffer.isEmpty {
                output += String(decoding: byteBuffer, as: UTF8.self)
                byteBuffer.removeAll(keepingCapacity: true)
            }
        }

        for id in tokenIDs {
            let type = tokenTypes[id]
            if type == 6 {
                let token = tokens[id]
                if token.hasPrefix("<0x"), token.hasSuffix(">"),
                   let byte = UInt8(token.dropFirst(3).dropLast(), radix: 16) {
                    byteBuffer.append(byte)
                }
                continue
            }
            flushBytes()
            if id == bosTokenID || id == eosTokenID || type == 3 || type == 5 {
                continue
            }
            if type == 2 {
                output += "�"
                continue
            }
            output += tokens[id].replacingOccurrences(of: "▁", with: " ")
        }
        flushBytes()
        if output.hasPrefix(" ") { output.removeFirst() }
        return output
    }
}
