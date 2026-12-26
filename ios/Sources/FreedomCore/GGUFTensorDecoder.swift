import Foundation

public enum GGUFTensorDecodingError: Error, Equatable {
    case invalidShape
    case tensorTooLarge
    case unsupportedType(UInt32)
    case truncatedPayload
    case nonFiniteValue
}

/// First-party decoder for common GGUF tensor encodings.
/// Supports F32, F16, Q4_0, Q4_1, Q5_0, Q5_1, Q8_0, IQ4_NL, IQ4_XS, Q2_K, Q3_K, Q4_K, Q5_K, and Q6_K GGML tensor blocks.
public enum GGUFTensorDecoder {
    public static let maximumTensorElements = 64 * 1024 * 1024

    /// Converts an IEEE-754 binary16 bit pattern to binary32 without relying on
    /// platform-specific Float16 initializers. GGUF stores these values little-endian.
    private static func float16ToFloat(_ bits: UInt16) -> Float {
        let sign = UInt32(bits & 0x8000) << 16
        let exponent = UInt32((bits >> 10) & 0x1f)
        var mantissa = UInt32(bits & 0x03ff)
        if exponent == 0 {
            if mantissa == 0 { return Float(bitPattern: sign) }
            var unbiasedExponent = -14
            while (mantissa & 0x0400) == 0 {
                mantissa <<= 1
                unbiasedExponent -= 1
            }
            mantissa &= 0x03ff
            let floatExponent = UInt32(unbiasedExponent + 127)
            return Float(bitPattern: sign | (floatExponent << 23) | (mantissa << 13))
        }
        if exponent == 0x1f {
            return Float(bitPattern: sign | 0x7f80_0000 | (mantissa << 13))
        }
        let floatExponent = exponent + (127 - 15)
        return Float(bitPattern: sign | (floatExponent << 23) | (mantissa << 13))
    }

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
        case 30:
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
        case 10, 11:
            guard elementCount % 256 == 0 else {
                throw GGUFTensorDecodingError.invalidShape
            }
            let blockBytes = tensor.ggmlType == 10 ? 84 : 110
            let (bytes, overflow) = (elementCount / 256).multipliedReportingOverflow(by: blockBytes)
            guard !overflow else { throw GGUFTensorDecodingError.invalidShape }
            payloadBytes = bytes
        case 12, 13, 14, 23:
            guard elementCount % 256 == 0 else {
                throw GGUFTensorDecodingError.invalidShape
            }
            let blockBytes: Int
            switch tensor.ggmlType {
            case 12: blockBytes = 144
            case 13: blockBytes = 176
            case 14: blockBytes = 210
            default: blockBytes = 136
            }
            let (bytes, overflow) = (elementCount / 256).multipliedReportingOverflow(by: blockBytes)
            guard !overflow else { throw GGUFTensorDecodingError.invalidShape }
            payloadBytes = bytes
        case 3, 6, 7, 8, 20:
            guard elementCount % 32 == 0 else {
                throw GGUFTensorDecodingError.invalidShape
            }
            let blockBytes: Int
            switch tensor.ggmlType {
            case 3: blockBytes = 20
            case 6: blockBytes = 22
            case 7: blockBytes = 24
            case 20: blockBytes = 18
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
                let value = float16ToFloat(bits)
                guard value.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                values.append(value)
            }
        case 30:
            for index in 0..<elementCount {
                let offset = payloadStart + index * 2
                let bits = UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
                let value = Float(bitPattern: UInt32(bits) << 16)
                guard value.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                values.append(value)
            }
        case 11:
            values = try decodeQ3K(data, payloadStart: payloadStart, elementCount: elementCount)
        case 10:
            values = try decodeQ2K(
                data,
                payloadStart: payloadStart,
                elementCount: elementCount
            )
        case 12:
            values = try decodeQ4K(
                data,
                payloadStart: payloadStart,
                elementCount: elementCount
            )
        case 13:
            values = try decodeQ5K(
                data,
                payloadStart: payloadStart,
                elementCount: elementCount
            )
        case 14:
            values = try decodeQ6K(data, payloadStart: payloadStart, elementCount: elementCount)
        case 23:
            values = try decodeIQ4XS(data, payloadStart: payloadStart, elementCount: elementCount)
        case 20:
            values = try decodeIQ4NL(data, payloadStart: payloadStart, elementCount: elementCount)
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
                let scale = float16ToFloat(scaleBits)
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
                    minimum = float16ToFloat(minimumBits)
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
    /// Q4_K uses 256-value super-blocks: d, dmin, 12 packed scale/min
    /// bytes, and 128 bytes of paired 4-bit values.
    private static func decodeQ4K(
        _ data: Data,
        payloadStart: Int,
        elementCount: Int
    ) throws -> [Float] {
        var output = [Float](repeating: 0, count: elementCount)
        let blockCount = elementCount / 256

        for block in 0..<blockCount {
            let base = payloadStart + block * 144
            let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
            let minBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
            let d = float16ToFloat(dBits)
            let dmin = float16ToFloat(minBits)
            guard d.isFinite, dmin.isFinite else {
                throw GGUFTensorDecodingError.nonFiniteValue
            }

            let scales = (0..<12).map { Int(data[base + 4 + $0]) }
            let quantStart = base + 16
            let outputStart = block * 256

            func scaleAndMinimum(_ index: Int) -> (Int, Int) {
                if index < 4 {
                    return (scales[index] & 0x3f, scales[index + 4] & 0x3f)
                }
                let scale = (scales[index + 4] & 0x0f)
                    | ((scales[index - 4] >> 6) << 4)
                let minimum = (scales[index + 4] >> 4)
                    | ((scales[index] >> 6) << 4)
                return (scale, minimum)
            }

            for group in 0..<4 {
                let (scale0, minimum0) = scaleAndMinimum(group * 2)
                let (scale1, minimum1) = scaleAndMinimum(group * 2 + 1)
                for index in 0..<32 {
                    let packed = Int(data[quantStart + group * 32 + index])
                    let low = Float(packed & 0x0f)
                    let high = Float(packed >> 4)
                    output[outputStart + group * 64 + index] =
                        d * Float(scale0) * low - dmin * Float(minimum0)
                    output[outputStart + group * 64 + index + 32] =
                        d * Float(scale1) * high - dmin * Float(minimum1)
                }
            }
        }
        guard output.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        return output
    }

    /// Q5_K uses the Q4_K scale/min layout plus 32 bytes of packed fifth bits.
    /// Each 176-byte super-block represents 256 values.
    /// Q6_K: 128 low-nibble bytes, 64 two-bit high-plane bytes,
    /// 16 signed subgroup scales, and one FP16 scale (210 bytes/block).
    private static func decodeQ6K(
        _ data: Data,
        payloadStart: Int,
        elementCount: Int
    ) throws -> [Float] {
        var output = [Float](repeating: 0, count: elementCount)
        for block in 0..<(elementCount / 256) {
            let base = payloadStart + block * 210
            let dBits = UInt16(data[base + 208]) | (UInt16(data[base + 209]) << 8)
            let d = float16ToFloat(dBits)
            guard d.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            let out = block * 256
            for half in 0..<2 {
                for lane in 0..<32 {
                    let ql0 = Int(data[base + half * 64 + lane])
                    let ql1 = Int(data[base + half * 64 + lane + 32])
                    let qh = Int(data[base + 128 + half * 32 + lane])
                    let iscale = lane / 16
                    let scaleBase = half * 8 + iscale
                    let q1 = (ql0 & 0x0f) | ((qh & 0x03) << 4)
                    let q2 = (ql1 & 0x0f) | (((qh >> 2) & 0x03) << 4)
                    let q3 = (ql0 >> 4) | (((qh >> 4) & 0x03) << 4)
                    let q4 = (ql1 >> 4) | (((qh >> 6) & 0x03) << 4)
                    let s1 = Int(Int8(bitPattern: data[base + 192 + scaleBase]))
                    let s2 = Int(Int8(bitPattern: data[base + 192 + scaleBase + 2]))
                    let s3 = Int(Int8(bitPattern: data[base + 192 + scaleBase + 4]))
                    let s4 = Int(Int8(bitPattern: data[base + 192 + scaleBase + 6]))
                    output[out + half * 128 + lane] = d * Float(s1 * (q1 - 32))
                    output[out + half * 128 + lane + 32] = d * Float(s2 * (q2 - 32))
                    output[out + half * 128 + lane + 64] = d * Float(s3 * (q3 - 32))
                    output[out + half * 128 + lane + 96] = d * Float(s4 * (q4 - 32))
                }
            }
        }
        guard output.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        return output
    }

    private static func decodeQ5K(
        _ data: Data,
        payloadStart: Int,
        elementCount: Int
    ) throws -> [Float] {
        var output = [Float](repeating: 0, count: elementCount)
        let blockCount = elementCount / 256
        for block in 0..<blockCount {
            let base = payloadStart + block * 176
            let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
            let minBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
            let d = float16ToFloat(dBits)
            let dmin = float16ToFloat(minBits)
            guard d.isFinite, dmin.isFinite else {
                throw GGUFTensorDecodingError.nonFiniteValue
            }
            let scales = (0..<12).map { Int(data[base + 4 + $0]) }
            let highBitsStart = base + 16
            let quantStart = base + 48
            let outputStart = block * 256
            func scaleAndMinimum(_ index: Int) -> (Int, Int) {
                if index < 4 {
                    return (scales[index] & 0x3f, scales[index + 4] & 0x3f)
                }
                return (
                    (scales[index + 4] & 0x0f) | ((scales[index - 4] >> 6) << 4),
                    (scales[index + 4] >> 4) | ((scales[index] >> 6) << 4)
                )
            }
            for group in 0..<4 {
                let (scale0, minimum0) = scaleAndMinimum(group * 2)
                let (scale1, minimum1) = scaleAndMinimum(group * 2 + 1)
                let highMask0 = UInt8(1 << (group * 2))
                let highMask1 = UInt8(1 << (group * 2 + 1))
                for index in 0..<32 {
                    let lowHighBits = data[highBitsStart + index]
                    let packed = Int(data[quantStart + group * 32 + index])
                    let low = Float((packed & 0x0f) | ((lowHighBits & highMask0) == 0 ? 0 : 16))
                    let high = Float((packed >> 4) | ((lowHighBits & highMask1) == 0 ? 0 : 16))
                    output[outputStart + group * 64 + index] =
                        d * Float(scale0) * low - dmin * Float(minimum0)
                    output[outputStart + group * 64 + index + 32] =
                        d * Float(scale1) * high - dmin * Float(minimum1)
                }
            }
        }
        guard output.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        return output
    }

    private static func decodeIQ4XS(
        _ data: Data,
        payloadStart: Int,
        elementCount: Int
    ) throws -> [Float] {
        let lookup: [Float] = [
            -127, -104, -83, -65, -49, -35, -22, -10,
            1, 13, 25, 38, 53, 69, 89, 113
        ]
        var output = [Float](repeating: 0, count: elementCount)
        for block in 0..<(elementCount / 256) {
            let base = payloadStart + block * 136
            let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
            let d = float16ToFloat(dBits)
            let highBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
            guard d.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            for subBlock in 0..<8 {
                let lowByte = Int(data[base + 4 + subBlock / 2])
                let low = (lowByte >> (4 * (subBlock % 2))) & 0x0f
                let high = (Int(highBits) >> (2 * subBlock)) & 0x03
                let scale = d * Float((low | (high << 4)) - 32)
                guard scale.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
                let quantStart = base + 8 + subBlock * 16
                let outputStart = block * 256 + subBlock * 32
                for index in 0..<16 {
                    let packed = data[quantStart + index]
                    output[outputStart + index] = scale * lookup[Int(packed & 0x0f)]
                    output[outputStart + index + 16] = scale * lookup[Int(packed >> 4)]
                }
            }
        }
        guard output.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        return output
    }

    private static func decodeIQ4NL(
        _ data: Data,
        payloadStart: Int,
        elementCount: Int
    ) throws -> [Float] {
        let lookup: [Float] = [
            -127, -104, -83, -65, -49, -35, -22, -10,
            1, 13, 25, 38, 53, 69, 89, 113
        ]
        var output = [Float](repeating: 0, count: elementCount)
        for block in 0..<(elementCount / 32) {
            let base = payloadStart + block * 18
            let scaleBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
            let scale = float16ToFloat(scaleBits)
            guard scale.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            let outputStart = block * 32
            for index in 0..<16 {
                let packed = data[base + 2 + index]
                output[outputStart + index] = scale * lookup[Int(packed & 0x0f)]
                output[outputStart + index + 16] = scale * lookup[Int(packed >> 4)]
            }
        }
        guard output.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        return output
    }

    /// Q3_K is hmask[32], qs[64], sixteen packed 6-bit scales[12], d[2].
    /// The reference layout stores 256 signed 3-bit values per 110-byte block.
    private static func decodeQ3K(
        _ data: Data,
        payloadStart: Int,
        elementCount: Int
    ) throws -> [Float] {
        var output = [Float](repeating: 0, count: elementCount)
        for block in 0..<(elementCount / 256) {
            let base = payloadStart + block * 110
            let dBits = UInt16(data[base + 108]) | (UInt16(data[base + 109]) << 8)
            let d = float16ToFloat(dBits)
            guard d.isFinite else { throw GGUFTensorDecodingError.nonFiniteValue }
            let hmaskStart = base
            let quantStart = base + 32
            let scalesStart = base + 96
            let outputStart = block * 256

            func signedScale(_ index: Int) -> Int {
                let low: Int
                if index < 8 {
                    low = Int(data[scalesStart + index]) & 0x0f
                } else {
                    low = Int(data[scalesStart + index - 8]) >> 4
                }
                let high = (Int(data[scalesStart + 8 + index % 4]) >> (2 * (index / 4))) & 0x03
                return (low | (high << 4)) - 32
            }

            var mask: UInt8 = 1
            var scaleIndex = 0
            for half in 0..<2 {
                var shift = 0
                for group in 0..<4 {
                    for lane in 0..<2 {
                        let scale = d * Float(signedScale(scaleIndex))
                        scaleIndex += 1
                        for index in 0..<16 {
                            let quantIndex = lane * 16 + index
                            let packed = Int(data[quantStart + half * 32 + quantIndex])
                            let low = (packed >> shift) & 0x03
                            let hasHighBit = (data[hmaskStart + quantIndex] & mask) != 0
                            let signed = low - (hasHighBit ? 0 : 4)
                            let outputIndex = outputStart + half * 128 + group * 32 + lane * 16 + index
                            output[outputIndex] = scale * Float(signed)
                        }
                    }
                    shift += 2
                    mask <<= 1
                }
            }
        }
        guard output.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        return output
    }

    /// Q2_K stores 16 packed scale/min bytes, 64 bytes of 2-bit quants,
    /// then the FP16 super-block scale and minimum (84 bytes total).
    private static func decodeQ2K(
        _ data: Data,
        payloadStart: Int,
        elementCount: Int
    ) throws -> [Float] {
        var output = [Float](repeating: 0, count: elementCount)
        for block in 0..<(elementCount / 256) {
            let base = payloadStart + block * 84
            let dBits = UInt16(data[base + 80]) | (UInt16(data[base + 81]) << 8)
            let minBits = UInt16(data[base + 82]) | (UInt16(data[base + 83]) << 8)
            let d = float16ToFloat(dBits)
            let dmin = float16ToFloat(minBits)
            guard d.isFinite, dmin.isFinite else {
                throw GGUFTensorDecodingError.nonFiniteValue
            }
            let outputStart = block * 256
            for halfBlock in 0..<2 {
                let quantStart = base + 16 + halfBlock * 32
                for group in 0..<4 {
                    let packedScale = Int(data[base + (halfBlock * 8) + group * 2])
                    let packedScaleNext = Int(data[base + (halfBlock * 8) + group * 2 + 1])
                    let shift = group * 2
                    let scale0 = Float(packedScale & 0x0f) * d
                    let minimum0 = Float(packedScale >> 4) * dmin
                    let scale1 = Float(packedScaleNext & 0x0f) * d
                    let minimum1 = Float(packedScaleNext >> 4) * dmin
                    for index in 0..<16 {
                        let q0 = Float((Int(data[quantStart + index]) >> shift) & 0x03)
                        let q1 = Float((Int(data[quantStart + index + 16]) >> shift) & 0x03)
                        output[outputStart + halfBlock * 128 + group * 32 + index] =
                            scale0 * q0 - minimum0
                        output[outputStart + halfBlock * 128 + group * 32 + index + 16] =
                            scale1 * q1 - minimum1
                    }
                }
            }
        }
        guard output.allSatisfy(\.isFinite) else {
            throw GGUFTensorDecodingError.nonFiniteValue
        }
        return output
    }


}
