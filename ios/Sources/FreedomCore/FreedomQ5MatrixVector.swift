import Foundation

/// Direct CPU operations for GGML Q5_0/Q5_1 blocks (32 values each).
/// The 5th quantization bit is stored in a separate 32-bit bitplane.
public enum FreedomQ5MatrixVector {
    private static let blockElements = 32

    private static func blockBytes(for type: UInt32) throws -> Int {
        switch type {
        case 6: return 22 // FP16 d + 4-byte qh + 16 packed nibbles
        case 7: return 24 // FP16 d + FP16 m + 4-byte qh + 16 packed nibbles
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
        let highBits: UInt32
        let quantBytesOffset: Int
    }

    private static func blockParameters(
        _ data: Data,
        block: Int,
        type: UInt32
    ) throws -> BlockParameters {
        let scale = try half(data, at: block)
        let minimum: Float
        let highBitsOffset: Int
        if type == 6 {
            minimum = 0
            highBitsOffset = block + 2
        } else {
            minimum = try half(data, at: block + 2)
            highBitsOffset = block + 4
        }
        let highBits = UInt32(data[highBitsOffset]) |
                       (UInt32(data[highBitsOffset + 1]) << 8) |
                       (UInt32(data[highBitsOffset + 2]) << 16) |
                       (UInt32(data[highBitsOffset + 3]) << 24)
        return BlockParameters(
            scale: scale,
            minimum: minimum,
            highBits: highBits,
            quantBytesOffset: highBitsOffset + 4
        )
    }

    private static func quantizedValue(
        _ data: Data,
        parameters: BlockParameters,
        index: Int,
        type: UInt32
    ) throws -> Float {
        let pairIndex = index % 16
        let packed = data[parameters.quantBytesOffset + pairIndex]
        let lowNibble = index < 16 ? Int(packed & 0x0f) : Int(packed >> 4)
        let bitPosition = pairIndex + (index < 16 ? 0 : 16)
        let fifthBit = Int((parameters.highBits >> UInt32(bitPosition)) & 1) << 4
        let quant = type == 6 ? Float(lowNibble | fifthBit) - 16 : Float(lowNibble | fifthBit)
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
                output[blockInRow * blockElements + index] = try quantizedValue(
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
                    sum += try quantizedValue(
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
