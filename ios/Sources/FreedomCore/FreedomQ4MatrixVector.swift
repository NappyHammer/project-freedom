import Foundation

/// Direct CPU matrix-vector and embedding-row operations for GGML Q4_0/Q4_1.
/// The source blocks stay packed in the local model's GGUF data.
public enum FreedomQ4MatrixVector {
    private static let blockElements = 32

    private static func blockBytes(for type: UInt32) throws -> Int {
        switch type {
        case 2: return 18 // FP16 d + 16 packed nibbles
        case 3: return 20 // FP16 d + FP16 m + 16 packed nibbles
        default: throw GGUFTensorDecodingError.invalidShape
        }
    }

    private static func validatedPayload(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        rows: Int,
        columns: Int
    ) throws -> (start: Int, blocksPerRow: Int, blockBytes: Int) {
        guard rows > 0, columns > 0, columns.isMultiple(of: blockElements),
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let bytes = try blockBytes(for: tensor.ggmlType)
        let blocksPerRow = columns / blockElements
        let (blockCount, countOverflow) = rows.multipliedReportingOverflow(by: blocksPerRow)
        guard !countOverflow, blockCount <= Int.max / bytes else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let payloadBytes = blockCount * bytes
        let start = tensorDataStart + tensor.offset
        guard start <= data.count, payloadBytes <= data.count - start else {
            throw GGUFTensorDecodingError.truncatedPayload
        }
        return (start, blocksPerRow, bytes)
    }

    private static func half(_ data: Data, at offset: Int) throws -> Float {
        let bits = UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
        let value = Float(Float16(bitPattern: bits))
        guard value.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
        return value
    }

    private struct BlockParameters {
        let scale: Float
        let minimum: Float
        let quantOffset: Int
    }

    private static func blockParameters(
        _ data: Data,
        block: Int,
        type: UInt32
    ) throws -> BlockParameters {
        let scale = try half(data, at: block)
        let minimum: Float
        let quantOffset: Int
        if type == 2 {
            minimum = 0
            quantOffset = block + 2
        } else {
            minimum = try half(data, at: block + 2)
            quantOffset = block + 4
        }
        return BlockParameters(scale: scale, minimum: minimum, quantOffset: quantOffset)
    }

    private static func value(
        _ data: Data,
        parameters: BlockParameters,
        index: Int,
        type: UInt32
    ) throws -> Float {
        let packed = data[parameters.quantOffset + index % 16]
        let nibble = index < 16 ? Int(packed & 0x0f) : Int(packed >> 4)
        let quant = type == 2 ? Float(nibble - 8) : Float(nibble)
        let result = parameters.scale * quant + parameters.minimum
        guard result.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
        return result
    }

    public static func decodeRow(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        row: Int,
        rows: Int,
        columns: Int
    ) throws -> [Float] {
        guard row >= 0, row < rows else { throw GGUFTensorDecodingError.invalidShape }
        let payload = try validatedPayload(
            tensor, from: data, tensorDataStart: tensorDataStart,
            rows: rows, columns: columns
        )
        var output = [Float](repeating: 0, count: columns)
        for blockInRow in 0..<payload.blocksPerRow {
            let base = payload.start + (row * payload.blocksPerRow + blockInRow) * payload.blockBytes
            let parameters = try blockParameters(data, block: base, type: tensor.ggmlType)
            for index in 0..<blockElements {
                output[blockInRow * blockElements + index] = try value(
                    data, parameters: parameters, index: index, type: tensor.ggmlType
                )
            }
        }
        return output
    }

    public static func multiply(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        input: [Float],
        rows: Int,
        columns: Int
    ) throws -> [Float] {
        guard input.count == columns else { throw GGUFTensorDecodingError.invalidShape }
        guard input.allSatisfy(\.isFinite) else { throw GGUFTensorDecodingError.nonFiniteValue }
        let payload = try validatedPayload(
            tensor, from: data, tensorDataStart: tensorDataStart,
            rows: rows, columns: columns
        )
        var output = [Float](repeating: 0, count: rows)
        for row in 0..<rows {
            var sum: Float = 0
            for blockInRow in 0..<payload.blocksPerRow {
                let base = payload.start + (row * payload.blocksPerRow + blockInRow) * payload.blockBytes
                let parameters = try blockParameters(data, block: base, type: tensor.ggmlType)
                let inputStart = blockInRow * blockElements
                for index in 0..<blockElements {
                    sum += try value(
                        data, parameters: parameters, index: index, type: tensor.ggmlType
                    ) * input[inputStart + index]
                }
            }
            guard sum.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            output[row] = sum
        }
        return output
    }
}
