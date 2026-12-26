import XCTest
@testable import FreedomCore

final class FreedomQ5KMatrixVectorTests: XCTestCase {
    private func fixture(rows: Int = 1, columns: Int = 256) -> Data {
        let blockCount = rows * (columns / 256)
        var data = Data(repeating: 0, count: blockCount * 176)
        for block in 0..<blockCount {
            let base = block * 176
            data[base] = 0x00
            data[base + 1] = 0x3c // d = 1
            data[base + 2] = 0x00
            data[base + 3] = 0x00 // dmin = 0
            for index in 0..<12 { data[base + 4 + index] = 1 }
            for index in 0..<32 { data[base + 16 + index] = 0xff }
            for index in 0..<128 { data[base + 48 + index] = 0x11 }
        }
        return data
    }

    func testDecodesQ5KBlockIncludingPackedFifthBits() throws {
        let tensor = GGUFTensorDescriptor(name: "q5_k", dimensions: [256, 1], ggmlType: 13, offset: 0)
        let data = fixture()
        let row = try FreedomQ5KMatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 1, columns: 256
        )
        XCTAssertEqual(row.count, 256)
        XCTAssertTrue(row.allSatisfy { $0 == 17 })
        let decoded = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(decoded, row)
    }

    func testFifthBitIsSelectedPerQuantGroup() throws {
        var data = fixture()
        for index in 0..<32 { data[16 + index] = 0x01 }
        let tensor = GGUFTensorDescriptor(name: "q5_k_bits", dimensions: [256, 1], ggmlType: 13, offset: 0)
        let row = try FreedomQ5KMatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 1, columns: 256
        )
        XCTAssertEqual(Array(row.prefix(32)), [Float](repeating: 17, count: 32))
        XCTAssertEqual(Array(row.dropFirst(32)), [Float](repeating: 1, count: 224))
        let result = try FreedomQ5KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        )
        XCTAssertEqual(result, [768])
    }

    func testMultipliesCompressedQ5KWeightsWithoutExpandingRows() throws {
        let tensor = GGUFTensorDescriptor(name: "q5_k", dimensions: [256, 2], ggmlType: 13, offset: 0)
        let result = try FreedomQ5KMatrixVector.multiply(
            tensor, from: fixture(rows: 2), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 2, columns: 256
        )
        XCTAssertEqual(result, [4352, 4352])
    }

    func testMatchesGGMLReferenceForMixedScalesMinsAndFifthBits() throws {
        var payload = Data(repeating: 0, count: 176)
        payload[0] = 0x00
        payload[1] = 0x40 // d = 2
        payload[2] = 0x00
        payload[3] = 0x38 // dmin = 0.5

        // Exercise both directly stored 6-bit scales/mins and the packed
        // high bits used by subgroups four through seven.
        for index in 0..<4 {
            payload[4 + index] = UInt8(index + 2) | 0x40
            payload[8 + index] = UInt8(index + 1)
            payload[12 + index] = UInt8((index + 1) << 4) | UInt8(index + 1)
        }
        for index in 0..<32 {
            payload[16 + index] = 0xff // fifth bit set in all eight subgroups
            payload[48 + index] = 0x32 // q0 = 2, q1 = 3
            payload[80 + index] = 0x54 // q2 = 4, q3 = 5
            payload[112 + index] = 0x76 // q4 = 6, q5 = 7
            payload[144 + index] = 0x98 // q6 = 8, q7 = 9
        }

        let tensor = GGUFTensorDescriptor(
            name: "q5k-reference",
            dimensions: [256, 1],
            ggmlType: 13,
            offset: 0
        )
        let row = try FreedomQ5KMatrixVector.decodeRow(
            tensor, from: payload, tensorDataStart: 0,
            row: 0, rows: 1, columns: 256
        )
        // Fixed values from GGML dequantize_row_q5_K, including the packed
        // fifth-bit plane and all eight mixed-scale subgroups.
        let expectedGroups: [Float] = [71.5, 113, 158.5, 208, 747.5, 827, 910.5, 998]
        for group in expectedGroups.indices {
            let range = (group * 32)..<((group + 1) * 32)
            XCTAssertEqual(Array(row[range]), [Float](repeating: expectedGroups[group], count: 32))
        }

        let result = try FreedomQ5KMatrixVector.multiply(
            tensor, from: payload, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        )
        XCTAssertEqual(result, [129088])
    }

    func testRejectsTruncatedQ5KPayloadAndInvalidInput() {
        let tensor = GGUFTensorDescriptor(name: "q5_k", dimensions: [256, 1], ggmlType: 13, offset: 0)
        XCTAssertThrowsError(try FreedomQ5KMatrixVector.multiply(
            tensor, from: Data(), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        ))
        XCTAssertThrowsError(try FreedomQ5KMatrixVector.multiply(
            tensor, from: fixture(), tensorDataStart: 0,
            input: [Float](repeating: .infinity, count: 256), rows: 1, columns: 256
        ))
    }
}
