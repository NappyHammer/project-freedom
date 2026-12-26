import XCTest
@testable import FreedomCore

#if canImport(Metal)
import Metal

final class FreedomMetalTensorExecutorTests: XCTestCase {
    func testAppleValidationRunnerExposesMetalDevice() {
        XCTAssertNotNil(
            MTLCreateSystemDefaultDevice(),
            "Apple-platform CI must expose Metal so CPU/Metal parity tests cannot silently skip."
        )
    }
    func testMetalMatrixMultiplicationMatchesKnownRowMajorResult() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        let executor = try FreedomMetalTensorExecutor()
        let result = try executor.multiply(
            lhs: [1, 2, 3, 4, 5, 6],
            rhs: [7, 8, 9, 10, 11, 12],
            rows: 2,
            inner: 3,
            columns: 2
        )
        XCTAssertEqual(result.count, 4)
        XCTAssertEqual(result[0], 58, accuracy: 0.0001)
        XCTAssertEqual(result[1], 64, accuracy: 0.0001)
        XCTAssertEqual(result[2], 139, accuracy: 0.0001)
        XCTAssertEqual(result[3], 154, accuracy: 0.0001)
    }

    func testQ4KMetalProjectionMatchesGGMLReferenceCPUResult() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        var data = Data(repeating: 0, count: 144)
        data[0] = 0x00; data[1] = 0x40
        data[2] = 0x00; data[3] = 0x38
        for index in 0..<4 {
            data[4 + index] = UInt8(index + 2) | 0x40
            data[8 + index] = UInt8(index + 1)
            data[12 + index] = UInt8((index + 1) << 4) | UInt8(index + 1)
        }
        for index in 0..<32 {
            data[16 + index] = 0x32
            data[48 + index] = 0x54
            data[80 + index] = 0x76
            data[112 + index] = 0x98
        }
        let tensor = GGUFTensorDescriptor(name: "q4k-metal-reference", dimensions: [256, 1], ggmlType: 12, offset: 0)
        let input = [Float](repeating: 1, count: 256)
        let expected = try FreedomQ4KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        )
        let executor = try FreedomMetalTensorExecutor(q4kCacheNamespace: "q4k-ggml-reference")
        let actual = try XCTUnwrap(executor.multiplyQ4K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        ))
        XCTAssertEqual(actual.count, expected.count)
        for index in expected.indices {
            XCTAssertEqual(actual[index], expected[index], accuracy: 0.01)
        }
    }

    func testQ5KMetalProjectionMatchesGGMLReferenceCPUResult() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        var data = Data(repeating: 0, count: 176)
        data[0] = 0x00; data[1] = 0x40
        data[2] = 0x00; data[3] = 0x38
        for index in 0..<4 {
            data[4 + index] = UInt8(index + 2) | 0x40
            data[8 + index] = UInt8(index + 1)
            data[12 + index] = UInt8((index + 1) << 4) | UInt8(index + 1)
        }
        for index in 0..<32 {
            data[16 + index] = 0xff
            data[48 + index] = 0x32
            data[80 + index] = 0x54
            data[112 + index] = 0x76
            data[144 + index] = 0x98
        }
        let tensor = GGUFTensorDescriptor(name: "q5k-metal-reference", dimensions: [256, 1], ggmlType: 13, offset: 0)
        let input = [Float](repeating: 1, count: 256)
        let expected = try FreedomQ5KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        )
        let executor = try FreedomMetalTensorExecutor(q4kCacheNamespace: "q5k-ggml-reference")
        let actual = try XCTUnwrap(executor.multiplyQ5K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        ))
        XCTAssertEqual(actual.count, expected.count)
        for index in expected.indices {
            XCTAssertEqual(actual[index], expected[index], accuracy: 0.01)
        }
    }

    func testQ4KMetalProjectionMatchesCPUReferenceAcrossPackedScaleGroups() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        var data = Data(repeating: 0, count: 144)
        data[1] = 0x40 // d = 2
        data[3] = 0x38 // dmin = 0.5
        for index in 0..<4 {
            data[4 + index] = UInt8(index + 2) | 0x40
            data[8 + index] = UInt8(index + 1)
            data[12 + index] = UInt8((index + 1) << 4) | UInt8(index + 1)
        }
        for index in 0..<32 {
            data[16 + index] = 0x32
            data[48 + index] = 0x54
            data[80 + index] = 0x76
            data[112 + index] = 0x98
        }
        let tensor = GGUFTensorDescriptor(
            name: "q4k-metal-parity", dimensions: [256, 1], ggmlType: 12, offset: 0
        )
        let input = [Float](repeating: 1, count: 256)
        let expected = try FreedomQ4KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        )
        let executor = try FreedomMetalTensorExecutor(q4kCacheNamespace: "q4k-packed-groups-metal")
        let actual = try XCTUnwrap(executor.multiplyQ4K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        ))
        XCTAssertEqual(actual[0], expected[0], accuracy: 0.01)
    }

    func testQ5KMetalProjectionMatchesCPUReferenceAcrossFifthBitPlane() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        var data = Data(repeating: 0, count: 176)
        data[1] = 0x40 // d = 2
        data[3] = 0x38 // dmin = 0.5
        for index in 0..<4 {
            data[4 + index] = UInt8(index + 2) | 0x40
            data[8 + index] = UInt8(index + 1)
            data[12 + index] = UInt8((index + 1) << 4) | UInt8(index + 1)
        }
        for index in 0..<32 {
            data[16 + index] = 0xff
            data[48 + index] = 0x32
            data[80 + index] = 0x54
            data[112 + index] = 0x76
            data[144 + index] = 0x98
        }
        let tensor = GGUFTensorDescriptor(
            name: "q5k-metal-parity", dimensions: [256, 1], ggmlType: 13, offset: 0
        )
        let input = [Float](repeating: 1, count: 256)
        let expected = try FreedomQ5KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        )
        let executor = try FreedomMetalTensorExecutor(q4kCacheNamespace: "q5k-fifth-plane-metal")
        let actual = try XCTUnwrap(executor.multiplyQ5K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        ))
        XCTAssertEqual(actual[0], expected[0], accuracy: 0.01)
    }

    func testQ6KMetalProjectionMatchesCPUReference() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        let rows = 2
        let columns = 256
        var data = Data(repeating: 0, count: rows * 210)
        for row in 0..<rows {
            let base = row * 210
            data.replaceSubrange((base)..<(base + 128),
                                 with: repeatElement(UInt8(0x98), count: 128))
            data.replaceSubrange((base + 192)..<(base + 208),
                                 with: repeatElement(UInt8(1), count: 16))
            data[base + 208] = 0x00
            data[base + 209] = 0x3c // d = 1
        }
        let tensor = GGUFTensorDescriptor(
            name: "q6_k", dimensions: [columns, rows], ggmlType: 14, offset: 0
        )
        let input = [Float](repeating: 1, count: columns)
        let expected = try FreedomQ6KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: rows, columns: columns
        )
        let executor = try FreedomMetalTensorExecutor(q4kCacheNamespace: "q6k-metal-parity")
        let actual = try XCTUnwrap(executor.multiplyQ6K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: rows, columns: columns
        ))
        XCTAssertEqual(actual.count, expected.count)
        for index in expected.indices {
            XCTAssertEqual(actual[index], expected[index], accuracy: 0.01)
        }
    }

    func testQ6KMetalMatchesMixedHighPlanesAndSignedScales() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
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
        let tensor = GGUFTensorDescriptor(
            name: "q6_k_mixed", dimensions: [256, 1], ggmlType: 14, offset: 0
        )
        let input = [Float](repeating: 1, count: 256)
        let expected = try FreedomQ6KMatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        )
        let executor = try FreedomMetalTensorExecutor(q4kCacheNamespace: "q6k-mixed-metal-parity")
        let actual = try XCTUnwrap(executor.multiplyQ6K(
            tensor, from: data, tensorDataStart: 0,
            input: input, rows: 1, columns: 256
        ))
        XCTAssertEqual(actual[0], expected[0], accuracy: 0.01)
    }

    func testRejectsMismatchedTensorDimensions() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        let executor = try FreedomMetalTensorExecutor()
        XCTAssertThrowsError(try executor.multiply(
            lhs: [1, 2, 3],
            rhs: [1, 2],
            rows: 1,
            inner: 3,
            columns: 2
        ))
    }

    func testRejectsNonFiniteTensorValues() throws {
        guard MTLCreateSystemDefaultDevice() != nil else {
            throw XCTSkip("This runner does not expose a Metal device.")
        }
        let executor = try FreedomMetalTensorExecutor()
        XCTAssertThrowsError(try executor.multiply(
            lhs: [.infinity],
            rhs: [1],
            rows: 1,
            inner: 1,
            columns: 1
        ))
    }
}
#endif
