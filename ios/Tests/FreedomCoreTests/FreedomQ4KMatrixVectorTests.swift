import Foundation
import XCTest
#if canImport(Metal)
import Metal
#endif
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

    func testMatchesGGMLReferenceForMixedScalesAndMins() throws {
        var payload = Data(repeating: 0, count: 144)
        payload[0] = 0x00
        payload[1] = 0x40 // d = 2
        payload[2] = 0x00
        payload[3] = 0x38 // dmin = 0.5

        // The first four 6-bit scales/mins are stored directly. The final
        // four use the packed high bits shared across the 12-byte scale field.
        for index in 0..<4 {
            payload[4 + index] = UInt8(index + 2) | 0x40
            payload[8 + index] = UInt8(index + 1)
            payload[12 + index] = UInt8((index + 1) << 4) | UInt8(index + 1)
        }
        for index in 0..<32 {
            payload[16 + index] = 0x32 // q0 = 2, q1 = 3
            payload[48 + index] = 0x54 // q2 = 4, q3 = 5
            payload[80 + index] = 0x76 // q4 = 6, q5 = 7
            payload[112 + index] = 0x98 // q6 = 8, q7 = 9
        }

        let tensor = GGUFTensorDescriptor(
            name: "q4k-reference",
            dimensions: [256, 1],
            ggmlType: 12,
            offset: 0
        )
        let row = try FreedomQ4KMatrixVector.decodeRow(
            tensor, from: payload, tensorDataStart: 0,
            row: 0, rows: 1, columns: 256
        )
        // Fixed values from GGML dequantize_row_q4_K:
        // d*scale*q - dmin*minimum for all eight 32-value subgroups.
        let expectedGroups: [Float] = [7.5, 17, 30.5, 48, 203.5, 251, 302.5, 358]
        for group in expectedGroups.indices {
            let range = (group * 32)..<((group + 1) * 32)
            XCTAssertEqual(Array(row[range]), [Float](repeating: expectedGroups[group], count: 32))
        }

        let result = try FreedomQ4KMatrixVector.multiply(
            tensor, from: payload, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 256), rows: 1, columns: 256
        )
        XCTAssertEqual(result, [38976])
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

    #if canImport(Metal)
    func testMetalQ4KMatchesCPUReferenceWhenDeviceAvailable() throws {
        guard let device = MTLCreateSystemDefaultDevice() else {
            throw XCTSkip("No Metal device is available on this runner.")
        }
        let tensor = GGUFTensorDescriptor(
            name: "metal_q4k",
            dimensions: [512, 2],
            ggmlType: 12,
            offset: 32
        )
        var data = Data(repeating: 0, count: 32 + 4 * 144)
        for block in 0..<4 {
            let base = 32 + block * 144
            data[base] = 0x00
            data[base + 1] = 0x3c // d = 1
            data[base + 2] = 0x00
            data[base + 3] = 0x38 // dmin = 0.5
            for index in 0..<4 {
                data[base + 4 + index] = 1
                data[base + 8 + index] = 1
                data[base + 12 + index] = 0x11
            }
            for index in 0..<128 {
                let low = UInt8(index % 16)
                let high = UInt8((index + block + 3) % 16)
                data[base + 16 + index] = low | (high << 4)
            }
        }
        let input = (0..<512).map { Float(($0 % 7) + 1) / 8 }
        let expected = try FreedomQ4KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 2, columns: 512
        )
        let executor = try FreedomMetalTensorExecutor(device: device, q4kCacheNamespace: "metal-test-fixture")
        let actual = try XCTUnwrap(try executor.multiplyQ4K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 2, columns: 512
        ))
        XCTAssertEqual(actual.count, expected.count)
        for index in expected.indices {
            XCTAssertEqual(actual[index], expected[index], accuracy: 0.05)
        }
    }

    func testMetalQ5KMatchesCPUReferenceWhenDeviceAvailable() throws {
        guard let device = MTLCreateSystemDefaultDevice() else {
            throw XCTSkip("No Metal device is available on this runner.")
        }
        let tensor = GGUFTensorDescriptor(
            name: "metal_q5k",
            dimensions: [512, 2],
            ggmlType: 13,
            offset: 32
        )
        var data = Data(repeating: 0, count: 32 + 4 * 176)
        for block in 0..<4 {
            let base = 32 + block * 176
            data[base] = 0x00
            data[base + 1] = 0x3c // d = 1
            data[base + 2] = 0x00
            data[base + 3] = 0x38 // dmin = 0.5
            for index in 0..<12 { data[base + 4 + index] = 1 }
            for index in 0..<32 {
                data[base + 16 + index] = UInt8((index * 7 + block * 3) & 0xff)
            }
            for index in 0..<128 {
                let low = UInt8(index % 16)
                let high = UInt8((index + block + 5) % 16)
                data[base + 48 + index] = low | (high << 4)
            }
        }
        let input = (0..<512).map { Float(($0 % 9) + 1) / 10 }
        let expected = try FreedomQ5KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 2, columns: 512
        )
        let executor = try FreedomMetalTensorExecutor(
            device: device, q4kCacheNamespace: "metal-q5k-test-fixture"
        )
        let actual = try XCTUnwrap(try executor.multiplyQ5K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 2, columns: 512
        ))
        XCTAssertEqual(actual.count, expected.count)
        for index in expected.indices {
            XCTAssertEqual(actual[index], expected[index], accuracy: 0.05)
        }
    }

    #endif

}
