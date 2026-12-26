import Foundation

/// Optional device execution boundary for compressed Q6_K matrix-vector projections.
public protocol FreedomQ6KMatrixVectorExecuting: Sendable {
    func multiplyQ6K(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        input: [Float],
        rows: Int,
        columns: Int
    ) throws -> [Float]?
}

/// Direct CPU Q6_K projection and single-row embedding path.
/// Block ordering and bit-plane unpacking follow GGML's reference dequantizer.
public enum FreedomQ6KMatrixVector {
    private static func decodeBlock(
        _ data: Data,
        base: Int,
        output: inout [Float],
        outputStart: Int
    ) throws {
        let dBits = UInt16(data[base + 208]) | (UInt16(data[base + 209]) << 8)
        let d = Float(Float16(bitPattern: dBits))
        guard d.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
        for half in 0..<2 {
            for lane in 0..<32 {
                let ql0 = Int(data[base + half * 64 + lane])
                let ql1 = Int(data[base + half * 64 + lane + 32])
                let qh = Int(data[base + 128 + half * 32 + lane])
                let scaleBase = half * 8 + lane / 16
                let q1 = (ql0 & 0x0f) | ((qh & 0x03) << 4)
                let q2 = (ql1 & 0x0f) | (((qh >> 2) & 0x03) << 4)
                let q3 = (ql0 >> 4) | (((qh >> 4) & 0x03) << 4)
                let q4 = (ql1 >> 4) | (((qh >> 6) & 0x03) << 4)
                let s1 = Int(Int8(bitPattern: data[base + 192 + scaleBase]))
                let s2 = Int(Int8(bitPattern: data[base + 192 + scaleBase + 2]))
                let s3 = Int(Int8(bitPattern: data[base + 192 + scaleBase + 4]))
                let s4 = Int(Int8(bitPattern: data[base + 192 + scaleBase + 6]))
                output[outputStart + half * 128 + lane] = d * Float(s1 * (q1 - 32))
                output[outputStart + half * 128 + lane + 32] = d * Float(s2 * (q2 - 32))
                output[outputStart + half * 128 + lane + 64] = d * Float(s3 * (q3 - 32))
                output[outputStart + half * 128 + lane + 96] = d * Float(s4 * (q4 - 32))
            }
        }
    }

    public static func decodeRow(
        _ tensor: GGUFTensorDescriptor, from data: Data, tensorDataStart: Int,
        row: Int, rows: Int, columns: Int
    ) throws -> [Float] {
        try validate(tensor, data: data, tensorDataStart: tensorDataStart, rows: rows, columns: columns)
        guard row >= 0, row < rows else { throw GGUFTensorDecodingError.invalidShape }
        let blocksPerRow = columns / 256
        let start = tensorDataStart + tensor.offset + row * blocksPerRow * 210
        var output = [Float](repeating: 0, count: columns)
        for block in 0..<blocksPerRow {
            try decodeBlock(data, base: start + block * 210, output: &output, outputStart: block * 256)
        }
        return output
    }

    public static func multiply(
        _ tensor: GGUFTensorDescriptor, from data: Data, tensorDataStart: Int,
        input: [Float], rows: Int, columns: Int
    ) throws -> [Float] {
        try validate(tensor, data: data, tensorDataStart: tensorDataStart, rows: rows, columns: columns)
        guard input.count == columns, input.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        let blocksPerRow = columns / 256
        let start = tensorDataStart + tensor.offset
        var output = [Float](repeating: 0, count: rows)
        var scratch = [Float](repeating: 0, count: 256)
        for row in 0..<rows {
            var sum: Float = 0
            for block in 0..<blocksPerRow {
                try decodeBlock(data, base: start + (row * blocksPerRow + block) * 210,
                                output: &scratch, outputStart: 0)
                for index in 0..<256 {
                    sum += scratch[index] * input[block * 256 + index]
                }
            }
            guard sum.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            output[row] = sum
        }
        return output
    }

    private static func validate(
        _ tensor: GGUFTensorDescriptor, data: Data, tensorDataStart: Int,
        rows: Int, columns: Int
    ) throws {
        guard rows > 0, columns > 0, columns.isMultiple(of: 256),
              rows <= Int.max / columns,
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 14, tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let blocks = rows.multipliedReportingOverflow(by: columns / 256)
        guard !blocks.overflow, blocks.partialValue <= Int.max / 210 else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let bytes = blocks.partialValue * 210
        let start = tensorDataStart + tensor.offset
        guard start <= data.count, bytes <= data.count - start else {
            throw GGUFTensorDecodingError.truncatedPayload
        }
    }
}
