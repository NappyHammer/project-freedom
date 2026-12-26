import Foundation

/// Direct CPU operations for GGML IQ4_NL. The format uses a 16-entry
/// nonlinear lookup table, one FP16 scale, and 16 packed bytes per 32 values.
public enum FreedomIQ4NLMatrixVector {
    private static let blockElements = 32
    private static let blockBytes = 18
    private static let values: [Float] = [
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
              tensor.ggmlType == 20,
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

    private static func scale(_ data: Data, at offset: Int) throws -> Float {
        let bits = UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
        let result = Float(Float16(bitPattern: bits))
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
            let base = payload.start + (row * payload.blocksPerRow + blockInRow) * blockBytes
            let d = try scale(data, at: base)
            for index in 0..<16 {
                let packed = data[base + 2 + index]
                let low = d * values[Int(packed & 0x0f)]
                let high = d * values[Int(packed >> 4)]
                guard low.isFinite, high.isFinite else {
                    throw GGUFTensorDecodingError.nonFiniteValue
                }
                output[blockInRow * blockElements + index] = low
                output[blockInRow * blockElements + index + 16] = high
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
                let d = try scale(data, at: base)
                let inputStart = blockInRow * blockElements
                for index in 0..<16 {
                    let packed = data[base + 2 + index]
                    let low = d * values[Int(packed & 0x0f)]
                    let high = d * values[Int(packed >> 4)]
                    sum += low * input[inputStart + index]
                    sum += high * input[inputStart + index + 16]
                }
            }
            guard sum.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            output[row] = sum
        }
        return output
    }
}
