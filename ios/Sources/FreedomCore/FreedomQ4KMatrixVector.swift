import Foundation

/// Optional device execution boundary for compressed Q4_K matrix-vector projections.
/// Returning nil asks the caller to use Freedom's deterministic CPU reference path.
public protocol FreedomQ4KMatrixVectorExecuting: Sendable {
    func multiplyQ4K(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        input: [Float],
        rows: Int,
        columns: Int
    ) throws -> [Float]?
}

/// Direct Q4_K matrix-vector projection. Quantized blocks remain compressed;
/// only the output vector is allocated. Rows must be block-aligned.
public enum FreedomQ4KMatrixVector {
    public static func decodeRow(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        row: Int,
        rows: Int,
        columns: Int
    ) throws -> [Float] {
        guard rows > 0, columns > 0, columns.isMultiple(of: 256),
              row >= 0, row < rows,
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 12,
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let blocksPerRow = columns / 256
        let totalBlocks = rows.multipliedReportingOverflow(by: blocksPerRow)
        guard !totalBlocks.overflow, totalBlocks.partialValue <= Int.max / 144 else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let payloadBytes = totalBlocks.partialValue * 144
        let payloadStart = tensorDataStart + tensor.offset
        guard payloadStart <= data.count, payloadBytes <= data.count - payloadStart else {
            throw GGUFTensorDecodingError.truncatedPayload
        }

        var output = [Float](repeating: 0, count: columns)
        for blockInRow in 0..<blocksPerRow {
            let base = payloadStart + (row * blocksPerRow + blockInRow) * 144
            let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
            let minBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
            let d = Float(Float16(bitPattern: dBits))
            let dmin = Float(Float16(bitPattern: minBits))
            guard d.isFinite, dmin.isFinite else {
                throw GGUFTensorDecodingError.nonFiniteValue
            }
            let packed = (0..<12).map { Int(data[base + 4 + $0]) }
            let quantStart = base + 16
            func scaleAndMinimum(_ index: Int) -> (Int, Int) {
                if index < 4 {
                    return (packed[index] & 0x3f, packed[index + 4] & 0x3f)
                }
                return (
                    (packed[index + 4] & 0x0f) | ((packed[index - 4] >> 6) << 4),
                    (packed[index + 4] >> 4) | ((packed[index] >> 6) << 4)
                )
            }
            for group in 0..<4 {
                let (scale0, minimum0) = scaleAndMinimum(group * 2)
                let (scale1, minimum1) = scaleAndMinimum(group * 2 + 1)
                for index in 0..<32 {
                    let q = Int(data[quantStart + group * 32 + index])
                    let first = d * Float(scale0) * Float(q & 0x0f) - dmin * Float(minimum0)
                    let second = d * Float(scale1) * Float(q >> 4) - dmin * Float(minimum1)
                    guard first.isFinite, second.isFinite else {
                        throw GGUFTensorDecodingError.nonFiniteValue
                    }
                    output[blockInRow * 256 + group * 64 + index] = first
                    output[blockInRow * 256 + group * 64 + index + 32] = second
                }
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
        guard rows > 0, columns > 0, columns.isMultiple(of: 256),
              rows <= Int.max / columns,
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 12,
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart,
              input.count == columns else {
            throw GGUFTensorDecodingError.invalidShape
        }

        guard input.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }

        let blockCountPerRow = columns / 256
        let totalBlocks = rows.multipliedReportingOverflow(by: blockCountPerRow)
        guard !totalBlocks.overflow,
              totalBlocks.partialValue <= Int.max / 144 else {
            throw GGUFTensorDecodingError.invalidShape
        }
        let payloadBytes = totalBlocks.partialValue * 144
        let payloadStart = tensorDataStart + tensor.offset
        guard payloadStart <= data.count,
              payloadBytes <= data.count - payloadStart else {
            throw GGUFTensorDecodingError.truncatedPayload
        }

        var output = [Float](repeating: 0, count: rows)
        for row in 0..<rows {
            var sum: Float = 0
            for blockInRow in 0..<blockCountPerRow {
                let block = row * blockCountPerRow + blockInRow
                let base = payloadStart + block * 144
                let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
                let minBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
                let d = Float(Float16(bitPattern: dBits))
                let dmin = Float(Float16(bitPattern: minBits))
                guard d.isFinite, dmin.isFinite else {
                    throw GGUFTensorDecodingError.nonFiniteValue
                }

                let packedScales = (0..<12).map { Int(data[base + 4 + $0]) }
                let quantStart = base + 16
                let inputStart = blockInRow * 256

                func scaleAndMinimum(_ index: Int) -> (Int, Int) {
                    if index < 4 {
                        return (packedScales[index] & 0x3f,
                                packedScales[index + 4] & 0x3f)
                    }
                    let scale = (packedScales[index + 4] & 0x0f)
                        | ((packedScales[index - 4] >> 6) << 4)
                    let minimum = (packedScales[index + 4] >> 4)
                        | ((packedScales[index] >> 6) << 4)
                    return (scale, minimum)
                }

                for group in 0..<4 {
                    let (scale0, minimum0) = scaleAndMinimum(group * 2)
                    let (scale1, minimum1) = scaleAndMinimum(group * 2 + 1)
                    for index in 0..<32 {
                        let packed = Int(data[quantStart + group * 32 + index])
                        let q0 = Float(packed & 0x0f)
                        let q1 = Float(packed >> 4)
                        let x0 = input[inputStart + group * 64 + index]
                        let x1 = input[inputStart + group * 64 + index + 32]
                        let w0 = d * Float(scale0) * q0 - dmin * Float(minimum0)
                        let w1 = d * Float(scale1) * q1 - dmin * Float(minimum1)
                        sum += w0 * x0 + w1 * x1
                    }
                }
            }
            guard sum.isFinite else {
                throw GGUFTensorDecodingError.nonFiniteValue
            }
            output[row] = sum
        }
        return output
    }
}
