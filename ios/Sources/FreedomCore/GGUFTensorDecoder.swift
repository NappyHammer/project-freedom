import Foundation

public enum GGUFTensorDecodingError: Error, Equatable {
    case invalidShape
    case tensorTooLarge
    case unsupportedType(UInt32)
    case truncatedPayload
    case nonFiniteValue
}

/// First-party decoder for common GGUF tensor encodings.
/// Supported GGML types: F32 (0), F16 (1), and Q4_0 (2).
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
        case 2:
            for block in 0..<(elementCount / 32) {
                let offset = payloadStart + block * 18
                let scaleBits = UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
                let scale = Float(Float16(bitPattern: scaleBits))
                guard scale.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                for index in 0..<16 {
                    let packed = data[offset + 2 + index]
                    let low = Int(packed & 0x0f) - 8
                    let high = Int(packed >> 4) - 8
                    values.append(scale * Float(low))
                    values.append(scale * Float(high))
                }
                // Q4_0 stores the low nibbles for elements 0...15 and the
                // high nibbles for elements 16...31; restore that order.
                let blockStart = values.count - 32
                let interleaved = values[blockStart...]
                var ordered = [Float](repeating: 0, count: 32)
                for index in 0..<16 {
                    ordered[index] = interleaved[index * 2]
                    ordered[index + 16] = interleaved[index * 2 + 1]
                }
                values.replaceSubrange(blockStart..<values.count, with: ordered)
            }
        default:
            throw GGUFTensorDecodingError.unsupportedType(tensor.ggmlType)
        }
        return values
    }
}
