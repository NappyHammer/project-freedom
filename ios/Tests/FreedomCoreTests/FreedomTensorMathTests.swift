import XCTest
@testable import FreedomCore

final class FreedomTensorMathTests: XCTestCase {
    func testAddAndElementwiseMultiply() throws {
        XCTAssertEqual(try FreedomTensorMath.add([1, 2], [3, 4]), [4, 6])
        XCTAssertEqual(try FreedomTensorMath.multiplyElementwise([2, 3], [4, 5]), [8, 15])
    }

    func testSiLUAndNumericallyStableSoftmax() throws {
        let silu = try FreedomTensorMath.silu([0, 1])
        XCTAssertEqual(silu[0], 0, accuracy: 1e-6)
        XCTAssertEqual(silu[1], 0.7310586, accuracy: 1e-5)

        let probabilities = try FreedomTensorMath.softmax([1000, 1001])
        XCTAssertEqual(probabilities[0], 0.2689414, accuracy: 1e-5)
        XCTAssertEqual(probabilities[1], 0.7310586, accuracy: 1e-5)
        XCTAssertEqual(probabilities.reduce(0, +), 1, accuracy: 1e-6)
    }

    func testRMSNormAndRoPE() throws {
        let normalized = try FreedomTensorMath.rmsNorm([3, 4], weights: [1, 1])
        XCTAssertEqual(normalized[0], 0.848528, accuracy: 1e-4)
        XCTAssertEqual(normalized[1], 1.131371, accuracy: 1e-4)

        let rotated = try FreedomTensorMath.applyRoPE(
            [1, 0], headCount: 1, headDimension: 2, position: 1, theta: 1
        )
        XCTAssertEqual(rotated[0], cos(1), accuracy: 1e-6)
        XCTAssertEqual(rotated[1], sin(1), accuracy: 1e-6)
    }

    func testMatrixMultiplyReference() throws {
        XCTAssertEqual(
            try FreedomTensorMath.matrixMultiply(
                lhs: [1, 2, 3, 4, 5, 6],
                rhs: [7, 8, 9, 10, 11, 12],
                rows: 2,
                inner: 3,
                columns: 2
            ),
            [58, 64, 139, 154]
        )
    }

    func testRejectsInvalidShapesParametersAndNonFiniteValues() {
        XCTAssertThrowsError(try FreedomTensorMath.add([1], [1, 2]))
        XCTAssertThrowsError(try FreedomTensorMath.rmsNorm([1, 2], weights: [1]))
        XCTAssertThrowsError(try FreedomTensorMath.rmsNorm([1], weights: [1], epsilon: 0))
        XCTAssertThrowsError(try FreedomTensorMath.softmax([.infinity]))
        XCTAssertThrowsError(
            try FreedomTensorMath.applyRoPE(
                [1, 2, 3], headCount: 1, headDimension: 3, position: 0
            )
        )
    }
}
