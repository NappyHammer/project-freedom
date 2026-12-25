import Foundation
import XCTest
@testable import FreedomCore

final class FreedomQ4KMatrixVectorTests: XCTestCase {
    func testMultipliesCompressedQ4KRowWithoutDecodingWeights() throws {
        var payload = Data(repeating: 0, count: 144)
        // d = 1, dmin = 0.
        payload[0] = 0x00
        payload[1] = 0x3c
        // First four 32-value scale groups use scale 1.
        for index in 0..<4 { payload[4 + index] = 1 }
        for index in 8..<12 { payload[4 + index] = 1 }
        // Q4_K stores 32 low/high nibble pairs for each 64-value group.
        for index in 0..<128 { payload[16 + index] = 0x11 }

        let tensor = GGUFTensorDescriptor(
            name: "q4k",
            dimensions: [256, 1],
            ggmlType: 12,
            offset: 0
        )
        let result = try FreedomQ4KMatrixVector.multiply(
            tensor,
            from: payload,
            tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256),
            rows: 1,
            columns: 256
        )

        XCTAssertEqual(result.count, 1)
        XCTAssertEqual(result[0], 256, accuracy: 0.0001)
    }

    func testRejectsNonBlockAlignedColumns() {
        let tensor = GGUFTensorDescriptor(
            name: "q4k",
            dimensions: [128, 1],
            ggmlType: 12,
            offset: 0
        )
        XCTAssertThrowsError(try FreedomQ4KMatrixVector.multiply(
            tensor,
            from: Data(repeating: 0, count: 144),
            tensorDataStart: 0,
            input: [Float](repeating: 1, count: 128),
            rows: 1,
            columns: 128
        ))
    }

    func testRejectsTruncatedPayload() {
        let tensor = GGUFTensorDescriptor(
            name: "q4k",
            dimensions: [256, 1],
            ggmlType: 12,
            offset: 0
        )
        XCTAssertThrowsError(try FreedomQ4KMatrixVector.multiply(
            tensor,
            from: Data(repeating: 0, count: 143),
            tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256),
            rows: 1,
            columns: 256
        )) { error in
            XCTAssertEqual(error as? GGUFTensorDecodingError, .truncatedPayload)
        }
    }

    func testRejectsNonFiniteInput() {
        let tensor = GGUFTensorDescriptor(
            name: "q4k",
            dimensions: [256, 1],
            ggmlType: 12,
            offset: 0
        )
        var input = [Float](repeating: 1, count: 256)
        input[0] = .infinity
        XCTAssertThrowsError(try FreedomQ4KMatrixVector.multiply(
            tensor,
            from: Data(repeating: 0, count: 144),
            tensorDataStart: 0,
            input: input,
            rows: 1,
            columns: 256
        )) { error in
            XCTAssertEqual(error as? GGUFTensorDecodingError, .nonFiniteValue)
        }
    }

    func testDecodesOnlyRequestedQ4KEmbeddingRow() throws {
        var payload = Data(repeating: 0, count: 288)
        // Row zero remains all-zero. Populate only row one.
        let rowStart = 144
        payload[rowStart] = 0x00
        payload[rowStart + 1] = 0x3c
        for index in 0..<4 { payload[rowStart + 4 + index] = 1 }
        for index in 8..<12 { payload[rowStart + 4 + index] = 1 }
        for index in 0..<128 { payload[rowStart + 16 + index] = 0x11 }

        let tensor = GGUFTensorDescriptor(
            name: "token_embd.weight",
            dimensions: [256, 2],
            ggmlType: 12,
            offset: 0
        )
        let row = try FreedomQ4KMatrixVector.decodeRow(
            tensor, from: payload, tensorDataStart: 0,
            row: 1, rows: 2, columns: 256
        )
        XCTAssertEqual(row.count, 256)
        XCTAssertEqual(row, [Float](repeating: 1, count: 256))
    }
}
