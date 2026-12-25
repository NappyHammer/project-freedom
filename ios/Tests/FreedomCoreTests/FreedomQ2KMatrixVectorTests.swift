import Foundation
import XCTest
@testable import FreedomCore

final class FreedomQ2KMatrixVectorTests: XCTestCase {
    private func fixture(rows: Int = 1, columns: Int = 256) -> Data {
        let blockCount = rows * (columns / 256)
        var data = Data(repeating: 0, count: blockCount * 84)
        for block in 0..<blockCount {
            let base = block * 84
            for index in 0..<16 { data[base + index] = 0x01 } // scale 1, min 0
            for index in 0..<64 { data[base + 16 + index] = 0xe4 }
            data[base + 80] = 0x00
            data[base + 81] = 0x3c // d = 1
            data[base + 82] = 0x00
            data[base + 83] = 0x00 // dmin = 0
        }
        return data
    }

    func testDecodesAllQ2KBitPlanesInReferenceOrder() throws {
        let tensor = GGUFTensorDescriptor(name: "q2_k", dimensions: [256, 1], ggmlType: 10, offset: 0)
        let data = fixture()
        let row = try FreedomQ2KMatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 1, columns: 256
        )
        let expected = [Float](repeating: 0, count: 32)
            + [Float](repeating: 1, count: 32)
            + [Float](repeating: 2, count: 32)
            + [Float](repeating: 3, count: 32)
            + [Float](repeating: 0, count: 32)
            + [Float](repeating: 1, count: 32)
            + [Float](repeating: 2, count: 32)
            + [Float](repeating: 3, count: 32)
        XCTAssertEqual(row, expected)
        XCTAssertEqual(try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0), expected)
    }

    func testMultipliesCompressedQ2KRowsWithoutExpandingMatrix() throws {
        let tensor = GGUFTensorDescriptor(name: "q2_k", dimensions: [256, 2], ggmlType: 10, offset: 0)
        let result = try FreedomQ2KMatrixVector.multiply(
            tensor, from: fixture(rows: 2), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 2, columns: 256
        )
        XCTAssertEqual(result, [192, 192])
    }

    func testRejectsTruncatedQ2KPayloadAndInvalidInput() {
        let tensor = GGUFTensorDescriptor(name: "q2_k", dimensions: [256, 1], ggmlType: 10, offset: 0)
        XCTAssertThrowsError(try FreedomQ2KMatrixVector.multiply(
            tensor, from: Data(), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        ))
        XCTAssertThrowsError(try FreedomQ2KMatrixVector.multiply(
            tensor, from: fixture(), tensorDataStart: 0,
            input: [Float](repeating: .infinity, count: 256), rows: 1, columns: 256
        ))
    }
}
