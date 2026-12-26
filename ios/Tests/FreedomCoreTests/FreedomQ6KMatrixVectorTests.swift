import Foundation
import XCTest
@testable import FreedomCore

final class FreedomQ6KMatrixVectorTests: XCTestCase {
    private func fixture(rows: Int = 1, columns: Int = 256) -> Data {
        var data = Data(repeating: 0, count: rows * (columns / 256) * 210)
        let blocks = rows * (columns / 256)
        for block in 0..<blocks {
            let base = block * 210
            // ql=0x98 gives low/high nibbles 8 and 9.
            data.replaceSubrange((base)..<(base + 128), with: repeatElement(UInt8(0x98), count: 128))
            // qh remains zero; every signed subgroup scale is +1.
            data.replaceSubrange((base + 192)..<(base + 208), with: repeatElement(UInt8(1), count: 16))
            data[base + 208] = 0x00
            data[base + 209] = 0x3c // d = 1
        }
        return data
    }

    func testDecodesQ6KLowAndHighNibblesWithTwoBitPlane() throws {
        let tensor = GGUFTensorDescriptor(name: "q6_k", dimensions: [256], ggmlType: 14, offset: 0)
        let decoded = try GGUFTensorDecoder.decode(tensor, from: fixture(), tensorDataStart: 0)
        XCTAssertEqual(decoded.filter { $0 == -24 }.count, 128)
        XCTAssertEqual(decoded.filter { $0 == -23 }.count, 128)
        let matrix = GGUFTensorDescriptor(name: "q6_k", dimensions: [256, 1], ggmlType: 14, offset: 0)
        let row = try FreedomQ6KMatrixVector.decodeRow(
            matrix, from: fixture(), tensorDataStart: 0, row: 0, rows: 1, columns: 256
        )
        XCTAssertEqual(row, decoded)
    }

    func testDecodesAllFourQ6KHighPlaneBitPairs() throws {
        var data = fixture()
        data[128] = 0xE4 // q1=00, q2=01, q3=10, q4=11 in the high plane.
        let tensor = GGUFTensorDescriptor(name: "q6_k", dimensions: [256], ggmlType: 14, offset: 0)
        let decoded = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(decoded[0], -24)
        XCTAssertEqual(decoded[32], -8)
        XCTAssertEqual(decoded[64], 9)
        XCTAssertEqual(decoded[96], 25)
    }

    func testMatchesGGMLReferenceForMixedQ6KPlanesAndSignedScales() throws {
        var data = Data(repeating: 0, count: 210)
        data[0] = 0xA5
        data[32] = 0x3C
        data[128] = 0xE4
        data[192] = 2
        data[193] = UInt8(bitPattern: -3)
        data[194] = 4
        data[195] = UInt8(bitPattern: -5)
        data[196] = 6
        data[197] = UInt8(bitPattern: -7)
        data[198] = 8
        data[199] = UInt8(bitPattern: -9)
        data[208] = 0x00
        data[209] = 0x38 // d = 0.5

        let tensor = GGUFTensorDescriptor(name: "q6_k", dimensions: [256], ggmlType: 14, offset: 0)
        let decoded = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)

        // Fixed expected values calculated from GGML's dequantize_row_q6_K
        // indexing: four qh bit-pairs, two 16-value scale groups, signed scales.
        XCTAssertEqual(decoded[0], -27)
        XCTAssertEqual(decoded[32], -8)
        XCTAssertEqual(decoded[64], 30)
        XCTAssertEqual(decoded[96], 76)
        XCTAssertEqual(decoded[16], 48)
        XCTAssertEqual(decoded[48], 80)
        XCTAssertEqual(decoded[80], 112)
        XCTAssertEqual(decoded[112], 144)
    }

    func testMultipliesCompressedQ6KRowsWithoutExpandingMatrix() throws {
        let tensor = GGUFTensorDescriptor(name: "q6_k", dimensions: [256, 2], ggmlType: 14, offset: 0)
        let result = try FreedomQ6KMatrixVector.multiply(
            tensor, from: fixture(rows: 2), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 2, columns: 256
        )
        XCTAssertEqual(result, [-6016, -6016])
    }

    func testRejectsTruncatedQ6KPayloadAndInvalidInput() {
        let tensor = GGUFTensorDescriptor(name: "q6_k", dimensions: [256, 1], ggmlType: 14, offset: 0)
        XCTAssertThrowsError(try FreedomQ6KMatrixVector.multiply(
            tensor, from: Data(), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        ))
        XCTAssertThrowsError(try FreedomQ6KMatrixVector.multiply(
            tensor, from: fixture(), tensorDataStart: 0,
            input: [Float](repeating: .nan, count: 256), rows: 1, columns: 256
        ))
    }
}
