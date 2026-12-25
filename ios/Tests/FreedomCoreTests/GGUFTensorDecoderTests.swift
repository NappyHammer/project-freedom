import XCTest
@testable import FreedomCore

final class GGUFTensorDecoderTests: XCTestCase {
    private func appendUInt16(_ value: UInt16, to data: inout Data) {
        data.append(UInt8(value & 0xff))
        data.append(UInt8((value >> 8) & 0xff))
    }

    private func appendFloat(_ value: Float, to data: inout Data) {
        let bits = value.bitPattern
        data.append(UInt8(bits & 0xff))
        data.append(UInt8((bits >> 8) & 0xff))
        data.append(UInt8((bits >> 16) & 0xff))
        data.append(UInt8((bits >> 24) & 0xff))
    }

    func testDecodesF32LittleEndianValues() throws {
        var data = Data()
        appendFloat(1.25, to: &data)
        appendFloat(-2.5, to: &data)
        let tensor = GGUFTensorDescriptor(
            name: "f32",
            dimensions: [2],
            ggmlType: 0,
            offset: 0
        )
        XCTAssertEqual(
            try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0),
            [1.25, -2.5]
        )
    }

    func testDecodesF16IncludingSubnormalValues() throws {
        var data = Data()
        appendUInt16(Float16(1.5).bitPattern, to: &data)
        appendUInt16(Float16.leastNonzeroMagnitude.bitPattern, to: &data)
        let tensor = GGUFTensorDescriptor(
            name: "f16",
            dimensions: [2],
            ggmlType: 1,
            offset: 0
        )
        let result = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(result[0], 1.5)
        XCTAssertEqual(result[1], Float(Float16.leastNonzeroMagnitude))
    }

    func testDecodesQ4ZeroBlockInGGUFElementOrder() throws {
        var data = Data()
        appendUInt16(Float16(1).bitPattern, to: &data)
        data.append(contentsOf: repeatElement(UInt8(0x98), count: 16))
        let tensor = GGUFTensorDescriptor(
            name: "q4",
            dimensions: [32],
            ggmlType: 2,
            offset: 0
        )
        let result = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(Array(result.prefix(16)), Array(repeating: 0, count: 16))
        XCTAssertEqual(Array(result.suffix(16)), Array(repeating: 1, count: 16))
    }

    func testRejectsTruncatedAndMisalignedQuantizedPayloads() {
        let truncated = GGUFTensorDescriptor(
            name: "f32", dimensions: [2], ggmlType: 0, offset: 0
        )
        XCTAssertThrowsError(
            try GGUFTensorDecoder.decode(truncated, from: Data([0, 0, 0, 0]), tensorDataStart: 0)
        ) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }

        let invalidQ4 = GGUFTensorDescriptor(
            name: "q4", dimensions: [31], ggmlType: 2, offset: 0
        )
        XCTAssertThrowsError(
            try GGUFTensorDecoder.decode(invalidQ4, from: Data(), tensorDataStart: 0)
        ) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .invalidShape)
        }
    }

    func testRejectsNonFiniteAndExcessivelyLargeTensors() {
        var nonFinite = Data()
        appendFloat(.infinity, to: &nonFinite)
        let f32 = GGUFTensorDescriptor(
            name: "bad", dimensions: [1], ggmlType: 0, offset: 0
        )
        XCTAssertThrowsError(
            try GGUFTensorDecoder.decode(f32, from: nonFinite, tensorDataStart: 0)
        ) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .nonFiniteValue)
        }

        let large = GGUFTensorDescriptor(
            name: "large", dimensions: [100, 100], ggmlType: 0, offset: 0
        )
        XCTAssertThrowsError(
            try GGUFTensorDecoder.decode(large, from: Data(), tensorDataStart: 0, maximumElements: 100)
        ) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .tensorTooLarge)
        }
    }
}
