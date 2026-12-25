import XCTest
@testable import FreedomCore

#if canImport(Metal)
import Metal

final class FreedomMetalTensorExecutorTests: XCTestCase {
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
