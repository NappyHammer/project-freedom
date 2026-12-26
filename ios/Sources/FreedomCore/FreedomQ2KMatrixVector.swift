import Foundation

/// Direct CPU path for compressed Q2_K projections and embedding rows.
public enum FreedomQ2KMatrixVector {
    private static func decodeBlock(
        _ data: Data,
        base: Int,
        output: inout [Float],
        outputStart: Int
    ) throws {
        let dBits = UInt16(data[base + 80]) | (UInt16(data[base + 81]) << 8)
        let minBits = UInt16(data[base + 82]) | (UInt16(data[base + 83]) << 8)
        let d = Float(Float16(bitPattern: dBits))
        let dmin = Float(Float16(bitPattern: minBits))
        guard d.isFinite, dmin.isFinite else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        for halfBlock in 0..<2 {
            let quantStart = base + 16 + halfBlock * 32
            for group in 0..<4 {
                let scale0 = Int(data[base + halfBlock * 8 + group * 2])
                let scale1 = Int(data[base + halfBlock * 8 + group * 2 + 1])
                let shift = group * 2
                let d0 = d * Float(scale0 & 0x0f)
                let m0 = dmin * Float(scale0 >> 4)
                let d1 = d * Float(scale1 & 0x0f)
                let m1 = dmin * Float(scale1 >> 4)
                for index in 0..<16 {
                    let q0 = Float((Int(data[quantStart + index]) >> shift) & 0x03)
                    let q1 = Float((Int(data[quantStart + index + 16]) >> shift) & 0x03)
                    output[outputStart + halfBlock * 128 + group * 32 + index] = d0 * q0 - m0
                    output[outputStart + halfBlock * 128 + group * 32 + index + 16] = d1 * q1 - m1
                }
            }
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
        try validate(tensor, data: data, tensorDataStart: tensorDataStart, rows: rows, columns: columns)
        guard row >= 0, row < rows else { throw GGUFTensorDecodingError.invalidShape }
        let blocksPerRow = columns / 256
        let start = tensorDataStart + tensor.offset + row * blocksPerRow * 84
        var output = [Float](repeating: 0, count: columns)
        for block in 0..<blocksPerRow {
            try decodeBlock(data, base: start + block * 84, output: &output, outputStart: block * 256)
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
        let payloadStart = tensorDataStart + tensor.offset
        var output = [Float](repeating: 0, count: rows)
        var scratch = [Float](repeating: 0, count: 256)
        for row in 0..<rows {
            var sum: Float = 0
            for block in 0..<blocksPerRow {
                try decodeBlock(
                    data,
                    base: payloadStart + (row * blocksPerRow + block) * 84,
                    output: &scratch,
                    outputStart: 0
                )
                let inputStart = block * 256
                for index in 0..<256 {
                    sum += scratch[index] * input[inputStart + index]
                }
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
              tensor.ggmlType == 10,
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let blockCount = rows.multipliedReportingOverflow(by: columns / 256)
        guard !blockCount.overflow, blockCount.partialValue <= Int.max / 84 else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let bytes = blockCount.partialValue * 84
        let start = tensorDataStart + tensor.offset
        guard start <= data.count, bytes <= data.count - start else {
            throw GGUFTensorDecodingError.truncatedPayload
        }
    }
}
