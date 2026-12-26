import Foundation

/// Direct CPU path for compressed Q3_K projections and embedding rows.
/// The block mapping follows GGML's Q3_K dequantization order.
public enum FreedomQ3KMatrixVector {
    private static func signedScale(_ data: Data, base: Int, index: Int) -> Int {
        let scales = base + 96
        let low: Int
        if index < 8 {
            low = Int(data[scales + index]) & 0x0f
        } else {
            low = Int(data[scales + index - 8]) >> 4
        }
        let high = (Int(data[scales + 8 + index % 4]) >> (2 * (index / 4))) & 0x03
        return (low | (high << 4)) - 32
    }

    private static func decodeBlock(
        _ data: Data,
        base: Int,
        output: inout [Float],
        outputStart: Int
    ) throws {
        let dBits = UInt16(data[base + 108]) | (UInt16(data[base + 109]) << 8)
        let d = Float(Float16(bitPattern: dBits))
        guard d.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }

        var mask: UInt8 = 1
        var scaleIndex = 0
        for half in 0..<2 {
            var shift = 0
            for group in 0..<4 {
                for lane in 0..<2 {
                    let scale = d * Float(signedScale(data, base: base, index: scaleIndex))
                    scaleIndex += 1
                    for index in 0..<16 {
                        let quantIndex = lane * 16 + index
                        let packed = Int(data[base + 32 + half * 32 + quantIndex])
                        let low = (packed >> shift) & 0x03
                        let hasHighBit = (data[base + quantIndex] & mask) != 0
                        let signed = low - (hasHighBit ? 0 : 4)
                        let destination = outputStart + half * 128 + group * 32 + lane * 16 + index
                        output[destination] = scale * Float(signed)
                    }
                }
                shift += 2
                mask <<= 1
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
        let start = tensorDataStart + tensor.offset + row * blocksPerRow * 110
        var output = [Float](repeating: 0, count: columns)
        for block in 0..<blocksPerRow {
            try decodeBlock(data, base: start + block * 110, output: &output, outputStart: block * 256)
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
                    base: payloadStart + (row * blocksPerRow + block) * 110,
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
              tensor.ggmlType == 11,
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let count = rows.multipliedReportingOverflow(by: columns / 256)
        guard !count.overflow, count.partialValue <= Int.max / 110 else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let bytes = count.partialValue * 110
        let start = tensorDataStart + tensor.offset
        guard start <= data.count, bytes <= data.count - start else {
            throw GGUFTensorDecodingError.truncatedPayload
        }
    }
}
