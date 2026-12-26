import XCTest
@testable import FreedomCore

final class FreedomQ8MatrixVectorTests: XCTestCase {
    private func fixture() -> Data {
        var data = Data()
        let scale = Float16(0.5).bitPattern
        for byte in [UInt8(scale & 0xff), UInt8(scale >> 8)] { data.append(byte) }
        for value in 1...32 { data.append(UInt8(bitPattern: Int8(value))) }
        for byte in [UInt8(scale & 0xff), UInt8(scale >> 8)] { data.append(byte) }
        for value in 1...32 { data.append(UInt8(bitPattern: Int8(-value))) }
        return data
    }

    private var descriptor: GGUFTensorDescriptor {
        GGUFTensorDescriptor(
            name: "q8.weight",
            dimensions: [32, 2],
            ggmlType: 8,
            offset: 0
        )
    }

    func testDecodesQ8RowsAndMultipliesCompressedMatrix() throws {
        let data = fixture()
        let first = try FreedomQ8MatrixVector.decodeRow(
            descriptor, from: data, tensorDataStart: 0,
            row: 0, rows: 2, columns: 32
        )
        let second = try FreedomQ8MatrixVector.decodeRow(
            descriptor, from: data, tensorDataStart: 0,
            row: 1, rows: 2, columns: 32
        )
        XCTAssertEqual(first, (1...32).map { Float($0) * 0.5 })
        XCTAssertEqual(second, (1...32).map { -Float($0) * 0.5 })

        let output = try FreedomQ8MatrixVector.multiply(
            descriptor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32),
            rows: 2, columns: 32
        )
        XCTAssertEqual(output[0], 264, accuracy: 0.001)
        XCTAssertEqual(output[1], -264, accuracy: 0.001)
    }

    func testRejectsTruncatedPayloadAndInvalidShape() {
        var truncated = fixture()
        truncated.removeLast()
        XCTAssertThrowsError(try FreedomQ8MatrixVector.multiply(
            descriptor, from: truncated, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32),
            rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }
        XCTAssertThrowsError(try FreedomQ8MatrixVector.decodeRow(
            descriptor, from: fixture(), tensorDataStart: 0,
            row: 2, rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .invalidShape)
        }
    }

    func testRejectsNonFiniteScaleAndInput() throws {
        var nonFinite = fixture()
        nonFinite[0] = 0
        nonFinite[1] = 0x7c
        XCTAssertThrowsError(try FreedomQ8MatrixVector.decodeRow(
            descriptor, from: nonFinite, tensorDataStart: 0,
            row: 0, rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .nonFiniteValue)
        }
        XCTAssertThrowsError(try FreedomQ8MatrixVector.multiply(
            descriptor, from: fixture(), tensorDataStart: 0,
            input: [Float](repeating: .infinity, count: 32),
            rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .nonFiniteValue)
        }
    }
}
