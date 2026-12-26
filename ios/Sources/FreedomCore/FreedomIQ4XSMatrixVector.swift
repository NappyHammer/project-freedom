import Foundation

/// Direct CPU operations for GGML IQ4_XS. Each 136-byte super-block contains
/// 256 values split into eight 32-value sub-blocks with six-bit local scales.
public enum FreedomIQ4XSMatrixVector {
    private static let blockElements = 256
    private static let subBlockElements = 32
    private static let blockBytes = 136
    private static let lookup: [Float] = [
        -127, -104, -83, -65, -49, -35, -22, -10,
        1, 13, 25, 38, 53, 69, 89, 113
    ]

    private static func validatedPayload(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        rows: Int,
        columns: Int
    ) throws -> (start: Int, blocksPerRow: Int) {
        guard rows > 0, columns > 0, columns.isMultiple(of: blockElements),
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 23,
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let blocksPerRow = columns / blockElements
        let (blockCount, countOverflow) = rows.multipliedReportingOverflow(by: blocksPerRow)
        guard !countOverflow, blockCount <= Int.max / blockBytes else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let payloadBytes = blockCount * blockBytes
        let start = tensorDataStart + tensor.offset
        guard start <= data.count, payloadBytes <= data.count - start else {
            throw GGUFTensorDecodingError.truncatedPayload
        }
        return (start, blocksPerRow)
    }

    private static func half(_ data: Data, at offset: Int) throws -> Float {
        let bits = UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
        let result = Float(Float16(bitPattern: bits))
        guard result.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
        return result
    }

    private static func subBlockScale(
        _ data: Data,
        base: Int,
        subBlock: Int
    ) -> Float {
        let lowByte = Int(data[base + 4 + subBlock / 2])
        let low = (lowByte >> (4 * (subBlock % 2))) & 0x0f
        let highBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
        let high = (Int(highBits) >> (2 * subBlock)) & 0x03
        return Float((low | (high << 4)) - 32)
    }

    private static func decodeSubBlock(
        _ data: Data,
        base: Int,
        subBlock: Int,
        d: Float,
        into output: inout [Float],
        outputStart: Int
    ) throws {
        let scale = d * subBlockScale(data, base: base, subBlock: subBlock)
        guard scale.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
        let quantStart = base + 8 + subBlock * 16
        for index in 0..<16 {
            let packed = data[quantStart + index]
            let low = scale * lookup[Int(packed & 0x0f)]
            let high = scale * lookup[Int(packed >> 4)]
            guard low.isFinite, high.isFinite else {
                throw GGUFTensorDecodingError.nonFiniteValue
            }
            output[outputStart + index] = low
            output[outputStart + index + 16] = high
        }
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
            let base = payload.start + (row * payload.blocksPerRow + blockInRow) * blockBytes
            let d = try half(data, at: base)
            let blockOutput = blockInRow * blockElements
            for subBlock in 0..<8 {
                try decodeSubBlock(
                    data, base: base, subBlock: subBlock, d: d,
                    into: &output, outputStart: blockOutput + subBlock * subBlockElements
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
                let base = payload.start + (row * payload.blocksPerRow + blockInRow) * blockBytes
                let d = try half(data, at: base)
                for subBlock in 0..<8 {
                    let scale = d * subBlockScale(data, base: base, subBlock: subBlock)
                    guard scale.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                    let quantStart = base + 8 + subBlock * 16
                    let inputStart = blockInRow * blockElements + subBlock * subBlockElements
                    for index in 0..<16 {
                        let packed = data[quantStart + index]
                        sum += scale * lookup[Int(packed & 0x0f)] * input[inputStart + index]
                        sum += scale * lookup[Int(packed >> 4)] * input[inputStart + index + 16]
                    }
                }
            }
            guard sum.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            output[row] = sum
        }
        return output
    }
}
