import XCTest
@testable import FreedomCore

final class FreedomIQ4NLMatrixVectorTests: XCTestCase {
    private let lookup: [Float] = [
        -127, -104, -83, -65, -49, -35, -22, -10,
        1, 13, 25, 38, 53, 69, 89, 113
    ]

    private func fixture() -> Data {
        var data = Data()
        let firstScale = Float16(0.5).bitPattern
        data.append(UInt8(firstScale & 0xff))
        data.append(UInt8(firstScale >> 8))
        for index in 0..<16 {
            data.append(UInt8(index | ((15 - index) << 4)))
        }
        let secondScale = Float16(1).bitPattern
        data.append(UInt8(secondScale & 0xff))
        data.append(UInt8(secondScale >> 8))
        data.append(contentsOf: [UInt8](repeating: 0x88, count: 16))
        return data
    }

    func testDecodesNonlinearLookupRowsAndMultipliesCompressedMatrix() throws {
        let tensor = GGUFTensorDescriptor(name: "iq4nl.weight", dimensions: [32, 2], ggmlType: 20, offset: 0)
        let data = fixture()
        let first = try FreedomIQ4NLMatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 2, columns: 32
        )
        var expected: [Float] = []
        for index in 0..<16 { expected.append(lookup[index] * 0.5) }
        for index in 0..<16 { expected.append(lookup[15 - index] * 0.5) }
        XCTAssertEqual(first, expected)
        let second = try FreedomIQ4NLMatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 1, rows: 2, columns: 32
        )
        XCTAssertEqual(second, [Float](repeating: 1, count: 32))

        let output = try FreedomIQ4NLMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )
        XCTAssertEqual(output[0], -94, accuracy: 0.001) // GGML IQ4_NL lookup-table reference sum.
        XCTAssertEqual(output[1], 32, accuracy: 0.001)

        let decoded = try GGUFTensorDecoder.decode(
            tensor, from: data, tensorDataStart: 0
        )
        XCTAssertEqual(decoded, first + second)
    }

    func testRejectsTruncatedAndNonFiniteIQ4NLPayloads() {
        let tensor = GGUFTensorDescriptor(name: "iq4nl.weight", dimensions: [32, 2], ggmlType: 20, offset: 0)
        var truncated = fixture()
        truncated.removeLast()
        XCTAssertThrowsError(try FreedomIQ4NLMatrixVector.multiply(
            tensor, from: truncated, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }
        var nonFinite = fixture()
        nonFinite[0] = 0
        nonFinite[1] = 0x7c
        XCTAssertThrowsError(try FreedomIQ4NLMatrixVector.decodeRow(
            tensor, from: nonFinite, tensorDataStart: 0,
            row: 0, rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .nonFiniteValue)
        }
    }
}
