import Foundation
import XCTest
@testable import FreedomCore

final class FreedomQ3KMatrixVectorTests: XCTestCase {
    private func fixture(rows: Int = 1, columns: Int = 256, highBits: Bool = true) -> Data {
        let blocks = rows * (columns / 256)
        var data = Data(repeating: 0, count: blocks * 110)
        for block in 0..<blocks {
            let base = block * 110
            // GGML stores eight low nibbles, eight high nibbles, then
            // four bytes containing the upper two bits of each scale.
            for index in 0..<8 {
                data[base + 96 + index] = 0x11
            }
            for index in 0..<4 {
                data[base + 104 + index] = 0xaa
            }
            data.replaceSubrange((base + 32)..<(base + 96), with: repeatElement(UInt8(0x55), count: 64))
            if highBits {
                data.replaceSubrange(base..<(base + 32), with: repeatElement(UInt8(0xff), count: 32))
            }
            data[base + 108] = 0x00
            data[base + 109] = 0x3c // d = 1
        }
        return data
    }

    func testDecodesQ3KThreeBitValuesAndPackedSixBitScales() throws {
        let tensor = GGUFTensorDescriptor(name: "q3_k", dimensions: [256], ggmlType: 11, offset: 0)
        let data = fixture()
        let decoded = try GGUFTensorDecoder.decode(tensor, from: data, tensorDataStart: 0)
        XCTAssertEqual(decoded, [Float](repeating: 1, count: 256))
        let matrixTensor = GGUFTensorDescriptor(
            name: "q3_k", dimensions: [256, 1], ggmlType: 11, offset: 0
        )
        let row = try FreedomQ3KMatrixVector.decodeRow(
            matrixTensor, from: data, tensorDataStart: 0, row: 0, rows: 1, columns: 256
        )
        XCTAssertEqual(row, decoded)
    }

    func testQ3KHighBitPlaneControlsSignedQuantization() throws {
        let tensor = GGUFTensorDescriptor(name: "q3_k", dimensions: [256], ggmlType: 11, offset: 0)
        let decoded = try GGUFTensorDecoder.decode(
            tensor, from: fixture(highBits: false), tensorDataStart: 0
        )
        XCTAssertEqual(decoded, [Float](repeating: -3, count: 256))
    }

    func testMultipliesCompressedQ3KRowsWithoutExpandingMatrix() throws {
        let tensor = GGUFTensorDescriptor(name: "q3_k", dimensions: [256, 2], ggmlType: 11, offset: 0)
        let result = try FreedomQ3KMatrixVector.multiply(
            tensor, from: fixture(rows: 2), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 2, columns: 256
        )
        XCTAssertEqual(result, [256, 256])
    }

    func testRejectsTruncatedQ3KPayloadAndInvalidInput() {
        let tensor = GGUFTensorDescriptor(name: "q3_k", dimensions: [256, 1], ggmlType: 11, offset: 0)
        XCTAssertThrowsError(try FreedomQ3KMatrixVector.multiply(
            tensor, from: Data(), tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        ))
        XCTAssertThrowsError(try FreedomQ3KMatrixVector.multiply(
            tensor, from: fixture(), tensorDataStart: 0,
            input: [Float](repeating: .infinity, count: 256), rows: 1, columns: 256
        ))
    }
}
