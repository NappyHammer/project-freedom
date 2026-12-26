import XCTest
@testable import FreedomCore

final class FreedomQ5MatrixVectorTests: XCTestCase {
    private func appendHalf(_ value: Float, to data: inout Data) {
        let bits = Float16(value).bitPattern
        data.append(UInt8(bits & 0xff))
        data.append(UInt8(bits >> 8))
    }

    private func appendHighBits(_ bits: UInt32, to data: inout Data) {
        for shift in stride(from: 0, through: 24, by: 8) {
            data.append(UInt8((bits >> UInt32(shift)) & 0xff))
        }
    }

    private func q5_0Fixture() -> Data {
        var data = Data()
        appendHalf(0.5, to: &data)
        appendHighBits(0x8001_0001, to: &data)
        for index in 0..<16 {
            data.append(UInt8(index | ((15 - index) << 4)))
        }
        appendHalf(0.5, to: &data)
        appendHighBits(0, to: &data)
        data.append(contentsOf: [UInt8](repeating: 0, count: 16))
        return data
    }

    private func q5_1Fixture() -> Data {
        var data = Data()
        appendHalf(0.5, to: &data)
        appendHalf(1, to: &data)
        appendHighBits(0x8001_0001, to: &data)
        for index in 0..<16 {
            data.append(UInt8(index | ((15 - index) << 4)))
        }
        appendHalf(0.5, to: &data)
        appendHalf(-1, to: &data)
        appendHighBits(0, to: &data)
        data.append(contentsOf: [UInt8](repeating: 0, count: 16))
        return data
    }

    func testQ5_0DecodesFifthBitPlaneAndMultipliesCompressedMatrix() throws {
        let tensor = GGUFTensorDescriptor(name: "q5_0", dimensions: [32, 2], ggmlType: 6, offset: 0)
        let data = q5_0Fixture()
        let row = try FreedomQ5MatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 2, columns: 32
        )
        var expected: [Float] = []
        for index in 0..<16 {
            let high = (index == 0) ? 16 : 0
            expected.append(Float(index | high) * 0.5 - 8)
        }
        for index in 0..<16 {
            let high = (index == 0 || index == 15) ? 16 : 0
            expected.append(Float((15 - index) | high) * 0.5 - 8)
        }
        XCTAssertEqual(row, expected)
        let output = try FreedomQ5MatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )
        XCTAssertEqual(output[0], expected.reduce(0, +), accuracy: 0.001)
        XCTAssertEqual(output[1], -256, accuracy: 0.001)
    }

    func testQ5_1DecodesFifthBitPlaneAndMinimumOffset() throws {
        let tensor = GGUFTensorDescriptor(name: "q5_1", dimensions: [32, 2], ggmlType: 7, offset: 0)
        let data = q5_1Fixture()
        let row = try FreedomQ5MatrixVector.decodeRow(
            tensor, from: data, tensorDataStart: 0, row: 0, rows: 2, columns: 32
        )
        var expected: [Float] = []
        for index in 0..<16 {
            let high = (index == 0) ? 16 : 0
            expected.append(Float(index | high) * 0.5 + 1)
        }
        for index in 0..<16 {
            let high = (index == 0 || index == 15) ? 16 : 0
            expected.append(Float((15 - index) | high) * 0.5 + 1)
        }
        XCTAssertEqual(row, expected)
        let output = try FreedomQ5MatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )
        XCTAssertEqual(output[0], expected.reduce(0, +), accuracy: 0.001)
        XCTAssertEqual(output[1], -32, accuracy: 0.001)
    }

    func testRejectsTruncatedQ5Payload() {
        let tensor = GGUFTensorDescriptor(name: "q5_0", dimensions: [32, 2], ggmlType: 6, offset: 0)
        var data = q5_0Fixture()
        data.removeLast()
        XCTAssertThrowsError(try FreedomQ5MatrixVector.multiply(
            tensor, from: data, tensorDataStart: 0,
            input: [Float](repeating: 1, count: 32), rows: 2, columns: 32
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }
    }
}
