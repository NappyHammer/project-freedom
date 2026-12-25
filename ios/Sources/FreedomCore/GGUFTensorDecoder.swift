import Foundation

public enum GGUFTensorDecodingError: Error, Equatable {
    case invalidShape
    case tensorTooLarge
    case unsupportedType(UInt32)
    case truncatedPayload
    case nonFiniteValue
}

/// First-party decoder for common GGUF tensor encodings.
/// Supports F32, F16, Q4_0, Q4_1, Q5_0, Q5_1, and Q8_0 GGML tensor blocks.
public enum GGUFTensorDecoder {
    public static let maximumTensorElements = 64 * 1024 * 1024

    public static func decode(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        maximumElements: Int = maximumTensorElements
    ) throws -> [Float] {
        guard tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart,
              !tensor.dimensions.isEmpty, maximumElements > 0 else {
            throw GGUFTensorDecodingError.invalidShape
        }

        var elementCount = 1
        for dimension in tensor.dimensions {
            guard dimension > 0 else { throw GGUFTensorDecodingError.invalidShape }
            let (next, overflow) = elementCount.multipliedReportingOverflow(by: dimension)
            guard !overflow else { throw GGUFTensorDecodingError.invalidShape }
            elementCount = next
        }
        guard elementCount <= maximumElements else {
            throw GGUFTensorDecodingError.tensorTooLarge
        }

        let payloadBytes: Int
        switch tensor.ggmlType {
        case 0:
            let (bytes, overflow) = elementCount.multipliedReportingOverflow(by: 4)
            guard !overflow else { throw GGUFTensorDecodingError.invalidShape }
            payloadBytes = bytes
        case 1:
            let (bytes, overflow) = elementCount.multipliedReportingOverflow(by: 2)
            guard !overflow else { throw GGUFTensorDecodingError.invalidShape }
            payloadBytes = bytes
        case 2:
            guard elementCount % 32 == 0 else {
                throw GGUFTensorDecodingError.invalidShape
            }
            let (bytes, overflow) = (elementCount / 32).multipliedReportingOverflow(by: 18)
            guard !overflow else { throw GGUFTensorDecodingError.invalidShape }
            payloadBytes = bytes
        case 3, 6, 7, 8:
            guard elementCount % 32 == 0 else {
                throw GGUFTensorDecodingError.invalidShape
            }
            let blockBytes: Int
            switch tensor.ggmlType {
            case 3: blockBytes = 20
            case 6: blockBytes = 22
            case 7: blockBytes = 24
            default: blockBytes = 34
            }
            let (bytes, overflow) = (elementCount / 32).multipliedReportingOverflow(by: blockBytes)
            guard !overflow else { throw GGUFTensorDecodingError.invalidShape }
            payloadBytes = bytes
        default:
            throw GGUFTensorDecodingError.unsupportedType(tensor.ggmlType)
        }

        let payloadStart = tensorDataStart + tensor.offset
        guard payloadStart <= data.count,
              payloadBytes <= data.count - payloadStart else {
            throw GGUFTensorDecodingError.truncatedPayload
        }

        var values = [Float]()
        values.reserveCapacity(elementCount)
        switch tensor.ggmlType {
        case 0:
            for index in 0..<elementCount {
                let offset = payloadStart + index * 4
                let bits = UInt32(data[offset])
                    | (UInt32(data[offset + 1]) << 8)
                    | (UInt32(data[offset + 2]) << 16)
                    | (UInt32(data[offset + 3]) << 24)
                let value = Float(bitPattern: bits)
                guard value.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                values.append(value)
            }
        case 1:
            for index in 0..<elementCount {
                let offset = payloadStart + index * 2
                let bits = UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
                let value = Float(Float16(bitPattern: bits))
                guard value.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                values.append(value)
            }
        case 2, 3, 6, 7, 8:
            values = [Float](repeating: 0, count: elementCount)
            let blockBytes: Int
            switch tensor.ggmlType {
            case 2: blockBytes = 18
            case 3: blockBytes = 20
            case 6: blockBytes = 22
            case 7: blockBytes = 24
            default: blockBytes = 34
            }
            for block in 0..<(elementCount / 32) {
                let offset = payloadStart + block * blockBytes
                let scaleBits = UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
                let scale = Float(Float16(bitPattern: scaleBits))
                guard scale.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                let blockStart = block * 32
                if tensor.ggmlType == 8 {
                    for index in 0..<32 {
                        let quantized = Int8(bitPattern: data[offset + 2 + index])
                        values[blockStart + index] = scale * Float(quantized)
                    }
                    continue
                }

                var minimum: Float = 0
                var highBits: UInt32 = 0
                var quantOffset = offset + 2
                if tensor.ggmlType == 3 || tensor.ggmlType == 7 {
                    let minimumBits = UInt16(data[offset + 2]) | (UInt16(data[offset + 3]) << 8)
                    minimum = Float(Float16(bitPattern: minimumBits))
                    guard minimum.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                    quantOffset = offset + 4
                }
                if tensor.ggmlType == 6 || tensor.ggmlType == 7 {
                    highBits = UInt32(data[quantOffset])
                        | (UInt32(data[quantOffset + 1]) << 8)
                        | (UInt32(data[quantOffset + 2]) << 16)
                        | (UInt32(data[quantOffset + 3]) << 24)
                    quantOffset += 4
                }
                for index in 0..<16 {
                    let packed = data[quantOffset + index]
                    var low = Int(packed & 0x0f)
                    var high = Int(packed >> 4)
                    if tensor.ggmlType == 2 {
                        low -= 8
                        high -= 8
                    } else if tensor.ggmlType == 6 || tensor.ggmlType == 7 {
                        low |= Int((highBits >> UInt32(index)) & 1) << 4
                        high |= Int((highBits >> UInt32(index + 16)) & 1) << 4
                        if tensor.ggmlType == 6 {
                            low -= 16
                            high -= 16
                        }
                    }
                    if tensor.ggmlType == 3 || tensor.ggmlType == 7 {
                        values[blockStart + index] = scale * Float(low) + minimum
                        values[blockStart + index + 16] = scale * Float(high) + minimum
                    } else {
                        values[blockStart + index] = scale * Float(low)
                        values[blockStart + index + 16] = scale * Float(high)
                    }
                }
            }
        default:
            throw GGUFTensorDecodingError.unsupportedType(tensor.ggmlType)
        }
        return values
    }
}
