import Foundation

/// Optional device execution boundary for compressed Q5_K matrix-vector projections.
public protocol FreedomQ5KMatrixVectorExecuting: Sendable {
    func multiplyQ5K(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        input: [Float],
        rows: Int,
        columns: Int
    ) throws -> [Float]?
}

/// Direct CPU reference path for compressed Q5_K matrices and embedding rows.
/// Q5_K weights remain in their 176-byte GGUF super-block representation.
public enum FreedomQ5KMatrixVector {
    private static func decodeBlock(
        _ data: Data,
        base: Int,
        input: [Float]?,
        output: inout [Float],
        outputStart: Int
    ) throws -> Float {
        let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
        let minBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
        let d = Float(Float16(bitPattern: dBits))
        let dmin = Float(Float16(bitPattern: minBits))
        guard d.isFinite, dmin.isFinite else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        let scales = (0..<12).map { Int(data[base + 4 + $0]) }
        let highStart = base + 16
        let quantStart = base + 48
        func scaleAndMinimum(_ index: Int) -> (Int, Int) {
            if index < 4 {
                return (scales[index] & 0x3f, scales[index + 4] & 0x3f)
            }
            return (
                (scales[index + 4] & 0x0f) | ((scales[index - 4] >> 6) << 4),
                (scales[index + 4] >> 4) | ((scales[index] >> 6) << 4)
            )
        }
        var sum: Float = 0
        for group in 0..<4 {
            let (scale0, minimum0) = scaleAndMinimum(group * 2)
            let (scale1, minimum1) = scaleAndMinimum(group * 2 + 1)
            let mask0 = UInt8(1 << (group * 2))
            let mask1 = UInt8(1 << (group * 2 + 1))
            for index in 0..<32 {
                let highBits = data[highStart + index]
                let packed = Int(data[quantStart + group * 32 + index])
                let q0 = Float((packed & 0x0f) | ((highBits & mask0) == 0 ? 0 : 16))
                let q1 = Float((packed >> 4) | ((highBits & mask1) == 0 ? 0 : 16))
                let w0 = d * Float(scale0) * q0 - dmin * Float(minimum0)
                let w1 = d * Float(scale1) * q1 - dmin * Float(minimum1)
                guard w0.isFinite, w1.isFinite else {
                    throw GGUFTensorDecodingError.nonFiniteValue
                }
                if let input {
                    sum += w0 * input[outputStart + group * 64 + index]
                    sum += w1 * input[outputStart + group * 64 + index + 32]
                } else {
                    output[outputStart + group * 64 + index] = w0
                    output[outputStart + group * 64 + index + 32] = w1
                }
            }
        }
        return sum
    }

    public static func decodeRow(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        row: Int,
        rows: Int,
        columns: Int
    ) throws -> [Float] {
        try validate(tensor, data: data, tensorDataStart: tensorDataStart, rows: rows, columns: columns)
        guard row >= 0, row < rows else { throw GGUFTensorDecodingError.invalidShape }
        let blocksPerRow = columns / 256
        let start = tensorDataStart + tensor.offset + row * blocksPerRow * 176
        var output = [Float](repeating: 0, count: columns)
        for block in 0..<blocksPerRow {
            _ = try decodeBlock(data, base: start + block * 176, input: nil, output: &output, outputStart: block * 256)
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
        try validate(tensor, data: data, tensorDataStart: tensorDataStart, rows: rows, columns: columns)
        guard input.count == columns, input.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        let blocksPerRow = columns / 256
        var output = [Float](repeating: 0, count: rows)
        let payloadStart = tensorDataStart + tensor.offset
        var scratch: [Float] = []
        for row in 0..<rows {
            var sum: Float = 0
            for block in 0..<blocksPerRow {
                let base = payloadStart + (row * blocksPerRow + block) * 176
                sum += try decodeBlock(
                    data, base: base, input: input, output: &scratch, outputStart: block * 256
                )
            }
            guard sum.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            output[row] = sum
        }
        return output
    }

    private static func validate(
        _ tensor: GGUFTensorDescriptor,
        data: Data,
        tensorDataStart: Int,
        rows: Int,
        columns: Int
    ) throws {
        guard rows > 0, columns > 0, columns.isMultiple(of: 256),
              rows <= Int.max / columns,
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 13,
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let blockCount = rows.multipliedReportingOverflow(by: columns / 256)
        guard !blockCount.overflow, blockCount.partialValue <= Int.max / 176 else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let bytes = blockCount.partialValue * 176
        let start = tensorDataStart + tensor.offset
        guard start <= data.count, bytes <= data.count - start else {
            throw GGUFTensorDecodingError.truncatedPayload
        }
    }
}
