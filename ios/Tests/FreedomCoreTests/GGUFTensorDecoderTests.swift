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

        var nonFiniteF16 = Data()
        appendUInt16(0x7c00, to: &nonFiniteF16) // IEEE-754 binary16 positive infinity
        let f16 = GGUFTensorDescriptor(
            name: "bad-f16", dimensions: [1], ggmlType: 1, offset: 0
        )
        XCTAssertThrowsError(
            try GGUFTensorDecoder.decode(f16, from: nonFiniteF16, tensorDataStart: 0)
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

    func testDecodesQ4_1WithScaleAndMinimum() throws {
        var data = Data()
        appendUInt16(Float16(1).bitPattern, to: &data)
        appendUInt16(Float16(2).bitPattern, to: &data)
        data.append(contentsOf: repeatElement(UInt8(0x10), count: 16))
        let tensor = GGUFTensorDescriptor(
            name: "q4_1", dimensions: [32], ggmlType: 3, offset: 0
        )
        let result = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(Array(result.prefix(16)), Array(repeating: 2, count: 16))
        XCTAssertEqual(Array(result.suffix(16)), Array(repeating: 3, count: 16))
    }

    func testDecodesQ5_0AndQ5_1HighBits() throws {
        var q5_0 = Data()
        appendUInt16(Float16(1).bitPattern, to: &q5_0)
        q5_0.append(contentsOf: [1, 0, 1, 0]) // set bit 0 and bit 16
        q5_0.append(contentsOf: repeatElement(UInt8(0), count: 16))
        let signed = GGUFTensorDescriptor(
            name: "q5_0", dimensions: [32], ggmlType: 6, offset: 0
        )
        let signedValues = try GGUFTensorDecoder.decode(signed, from: q5_0, tensorDataStart: 0)
        XCTAssertEqual(signedValues[0], 0)
        XCTAssertEqual(signedValues[16], 0)
        XCTAssertEqual(signedValues[1], -16)

        var q5_1 = Data()
        appendUInt16(Float16(1).bitPattern, to: &q5_1)
        appendUInt16(Float16(2).bitPattern, to: &q5_1)
        q5_1.append(contentsOf: [0, 0, 0, 0])
        q5_1.append(contentsOf: repeatElement(UInt8(0x10), count: 16))
        let affine = GGUFTensorDescriptor(
            name: "q5_1", dimensions: [32], ggmlType: 7, offset: 0
        )
        let affineValues = try GGUFTensorDecoder.decode(affine, from: q5_1, tensorDataStart: 0)
        XCTAssertEqual(affineValues[0], 2)
        XCTAssertEqual(affineValues[16], 3)
    }

    func testDecodesQ8_0SignedBytes() throws {
        var data = Data()
        appendUInt16(Float16(0.5).bitPattern, to: &data)
        data.append(contentsOf: [0xff, 0x02])
        data.append(contentsOf: repeatElement(UInt8(0), count: 30))
        let tensor = GGUFTensorDescriptor(
            name: "q8_0", dimensions: [32], ggmlType: 8, offset: 0
        )
        let result = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(result[0], -0.5)
        XCTAssertEqual(result[1], 1)
    }

    func testDecodesQ4KSuperBlockScaleAndNibbleOrder() throws {
        var data = Data()
        appendUInt16(Float16(1).bitPattern, to: &data) // d
        appendUInt16(Float16(0).bitPattern, to: &data) // dmin
        data.append(contentsOf: [1, 1, 1, 1, 0, 0, 0, 0])
        data.append(contentsOf: repeatElement(UInt8(0), count: 4))
        data.append(contentsOf: repeatElement(UInt8(0x11), count: 64))
        data.append(contentsOf: repeatElement(UInt8(0), count: 64))

        let tensor = GGUFTensorDescriptor(
            name: "q4_k", dimensions: [256], ggmlType: 12, offset: 0
        )
        let result = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(result.count, 256)
        XCTAssertEqual(Array(result.prefix(128)), Array(repeating: 1, count: 128))
        XCTAssertEqual(Array(result.suffix(128)), Array(repeating: 0, count: 128))
    }

    func testRejectsIncompleteQ4KSuperBlock() {
        let tensor = GGUFTensorDescriptor(
            name: "q4_k", dimensions: [255], ggmlType: 12, offset: 0
        )
        XCTAssertThrowsError(
            try GGUFTensorDecoder.decode(tensor, from: Data(), tensorDataStart: 0)
        ) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .invalidShape)
        }
    }
    func testQ4KMatrixVectorReadsCompressedBlocksWithoutFloatExpansion() throws {
        var data = Data()
        appendUInt16(Float16(1).bitPattern, to: &data)
        appendUInt16(Float16(0).bitPattern, to: &data)
        data.append(contentsOf: [1, 1, 1, 1, 0, 0, 0, 0])
        data.append(contentsOf: repeatElement(UInt8(0), count: 4))
        data.append(contentsOf: repeatElement(UInt8(0x11), count: 64))
        data.append(contentsOf: repeatElement(UInt8(0), count: 64))

        let tensor = GGUFTensorDescriptor(
            name: "q4_k", dimensions: [256, 1], ggmlType: 12, offset: 0
        )
        let result = try FreedomQ4KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256),
            rows: 1, columns: 256
        )
        XCTAssertEqual(result.count, 1)
        XCTAssertEqual(result[0], 128, accuracy: 0.001)
    }

    func testQ4KMatrixVectorRejectsTruncatedAndNonFiniteInput() {
        let tensor = GGUFTensorDescriptor(
            name: "q4_k", dimensions: [256, 1], ggmlType: 12, offset: 0
        )
        XCTAssertThrowsError(try FreedomQ4KMatrixVector.multiply(
            tensor, from: Data(), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }
        XCTAssertThrowsError(try FreedomQ4KMatrixVector.multiply(
            tensor, from: Data(repeating: 0, count: 144), tensorDataStart: 0,
            input: [Float](repeating: .infinity, count: 256), rows: 1, columns: 256
        ))
    }

}
