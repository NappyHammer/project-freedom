import XCTest
@testable import FreedomCore

final class FreedomIQ4XSMatrixVectorTests: XCTestCase {
    private func appendBlock(
        scale: Float,
        highScales: UInt16,
        lowScales: UInt8,
        quant: UInt8,
        to data: inout Data
    ) {
        let bits = Float16(scale).bitPattern
        data.append(UInt8(bits & 0xff))
        data.append(UInt8(bits >> 8))
        data.append(UInt8(highScales & 0xff))
        data.append(UInt8(highScales >> 8))
        data.append(contentsOf: [UInt8](repeating: lowScales, count: 4))
        data.append(contentsOf: [UInt8](repeating: quant, count: 128))
    }

    private func fixture() -> Data {
        var data = Data()
        for _ in 0..<1 {
            appendBlock(scale: 0.5, highScales: 0xaaaa, lowScales: 0x11, quant: 0x88, to: &data)
        }
        appendBlock(scale: 0, highScales: 0, lowScales: 0, quant: 0x88, to: &data)
        return data
    }

    func testDecodesIQ4XSSubBlockScalesAndMultipliesCompressedMatrix() throws {
        let tensor = GGUFTensorDescriptor(name: "iq4xs.weight", dimensions: [256, 2], ggmlType: 23, offset: 0)
        let data = fixture()
        let first = try FreedomIQ4XSMatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 2, columns: 256
        )
        XCTAssertEqual(first, [Float](repeating: 0.5, count: 256))
        let second = try FreedomIQ4XSMatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 1, rows: 2, columns: 256
        )
        XCTAssertEqual(second, [Float](repeating: 0, count: 256))

        let output = try FreedomIQ4XSMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 2, columns: 256
        )
        XCTAssertEqual(output[0], 128, accuracy: 0.001)
        XCTAssertEqual(output[1], 0, accuracy: 0.001)

        XCTAssertEqual(
            try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0),
            first + second
        )
    }

    func testRejectsTruncatedAndNonFiniteIQ4XSPayloads() {
        let tensor = GGUFTensorDescriptor(name: "iq4xs.weight", dimensions: [256, 2], ggmlType: 23, offset: 0)
        var truncated = fixture()
        truncated.removeLast()
        XCTAssertThrowsError(try FreedomIQ4XSMatrixVector.multiply(
            tensor, from: truncated, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 2, columns: 256
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }
        var nonFinite = fixture()
        nonFinite[0] = 0
        nonFinite[1] = 0x7c
        XCTAssertThrowsError(try FreedomIQ4XSMatrixVector.decodeRow(
            tensor, from: nonFinite, tensorDataStart: 0,
            row: 0, rows: 2, columns: 256
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .nonFiniteValue)
        }
    }
}
