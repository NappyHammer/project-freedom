import Foundation

/// Direct CPU operations for GGML Q8_0 matrices. The 34-byte block format
/// remains compressed in model storage: one FP16 scale and 32 signed bytes.
public enum FreedomQ8MatrixVector {
    private static let blockElements = 32
    private static let blockBytes = 34

    private static func validatedPayload(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        rows: Int,
        columns: Int
    ) throws -> (start: Int, blocksPerRow: Int) {
        guard rows > 0, columns > 0, columns.isMultiple(of: blockElements),
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 8,
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let blocksPerRow = columns / blockElements
        let (blockCount, countOverflow) = rows.multipliedReportingOverflow(by: blocksPerRow)
        guard !countOverflow,
              blockCount <= Int.max / blockBytes else {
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
        let value = Float(Float16(bitPattern: bits))
        guard value.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
        return value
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
            for index in 0..<blockElements {
                let q = Int8(bitPattern: data[base + 2 + index])
                let value = d * Float(q)
                guard value.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                output[blockInRow * blockElements + index] = value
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
        guard input.count == columns, input.allSatisfy(\.isFinite) else {
            throw input.count == columns
                ? GGUFTensorDecodingError.nonFiniteValue
                : GGUFTensorDecodingError.invalidShape
        }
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
                for index in 0..<blockElements {
                    let q = Int8(bitPattern: data[base + 2 + index])
                    sum += d * Float(q) * input[inputStart + index]
                }
            }
            guard sum.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            output[row] = sum
        }
        return output
    }
}
