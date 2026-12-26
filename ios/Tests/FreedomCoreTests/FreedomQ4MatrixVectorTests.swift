import XCTest
@testable import FreedomCore

final class FreedomQ4MatrixVectorTests: XCTestCase {
    private func appendHalf(_ value: Float, to data: inout Data) {
        let bits = Float16(value).bitPattern
        data.append(UInt8(bits & 0xff))
        data.append(UInt8(bits >> 8))
    }

    private func q4_0Fixture() -> Data {
        var data = Data()
        appendHalf(0.5, to: &data)
        for index in 0..<16 {
            data.append(UInt8(index | ((15 - index) << 4)))
        }
        appendHalf(0.5, to: &data)
        data.append(contentsOf: [UInt8](repeating: 0x88, count: 16))
        return data
    }

    private func q4_1Fixture() -> Data {
        var data = Data()
        appendHalf(0.5, to: &data)
        appendHalf(1, to: &data)
        for index in 0..<16 {
            data.append(UInt8(index | ((15 - index) << 4)))
        }
        appendHalf(0.5, to: &data)
        appendHalf(-1, to: &data)
        data.append(contentsOf: [UInt8](repeating: 0, count: 16))
        return data
    }

    func testQ4_0RowDecodeAndCompressedMultiply() throws {
        let tensor = GGUFTensorDescriptor(name: "q4_0", dimensions: [32, 2], ggmlType: 2, offset: 0)
        let data = q4_0Fixture()
        let row = try FreedomQ4MatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 2, columns: 32
        )
        var expected: [Float] = []
        for index in 0..<16 {
            expected.append(Float(index - 8) * 0.5)
        }
        for index in 0..<16 {
            expected.append(Float(15 - index - 8) * 0.5)
        }
        XCTAssertEqual(row, expected)
        let output = try FreedomQ4MatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )
        XCTAssertEqual(output[0], -8, accuracy: 0.001)
        XCTAssertEqual(output[1], 0, accuracy: 0.001)
    }

    func testQ4_1RowDecodeAndCompressedMultiply() throws {
        let tensor = GGUFTensorDescriptor(name: "q4_1", dimensions: [32, 2], ggmlType: 3, offset: 0)
        let data = q4_1Fixture()
        let row = try FreedomQ4MatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 2, columns: 32
        )
        var expected: [Float] = []
        for index in 0..<16 {
            expected.append(Float(index) * 0.5 + 1)
        }
        for index in 0..<16 {
            expected.append(Float(15 - index) * 0.5 + 1)
        }
        XCTAssertEqual(row, expected)
        let output = try FreedomQ4MatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )
        XCTAssertEqual(output[0], 152, accuracy: 0.001)
        XCTAssertEqual(output[1], -32, accuracy: 0.001)
    }

    func testRejectsTruncatedAndNonFiniteQ4Payloads() {
        let q4_0 = GGUFTensorDescriptor(name: "q4_0", dimensions: [32, 2], ggmlType: 2, offset: 0)
        var truncated = q4_0Fixture()
        truncated.removeLast()
        XCTAssertThrowsError(try FreedomQ4MatrixVector.multiply(
            q4_0, from: truncated, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }
        var nonFinite = q4_1Fixture()
        nonFinite[2] = 0
        nonFinite[3] = 0x7c
        let q4_1 = GGUFTensorDescriptor(name: "q4_1", dimensions: [32, 2], ggmlType: 3, offset: 0)
        XCTAssertThrowsError(try FreedomQ4MatrixVector.decodeRow(
            q4_1, from: nonFinite, tensorDataStart: 0,
            row: 0, rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .nonFiniteValue)
        }
    }
}
