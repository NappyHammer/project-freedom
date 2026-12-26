import XCTest
@testable import FreedomCore

final class FreedomBF16TensorDecoderTests: XCTestCase {
    private func tensor(_ count: Int = 3) -> GGUFTensorDescriptor {
        GGUFTensorDescriptor(
            name: "bf16.weight",
            dimensions: [count],
            ggmlType: 30,
            offset: 0
        )
    }

    func testDecodesLittleEndianBF16Values() throws {
        let data = Data([
            0x80, 0x3f, // 1.0
            0x00, 0xc0, // -2.0
            0x00, 0x3f  // 0.5
        ])
        XCTAssertEqual(
            try GGUFTensorDecoder.decode(tensor(), from: data, tensorDataStart: 0),
            [1, -2, 0.5]
        )
    }

    func testRejectsTruncatedAndNonFiniteBF16Payloads() {
        let truncated = Data([0x80, 0x3f, 0x00, 0xc0])
        XCTAssertThrowsError(try GGUFTensorDecoder.decode(
            tensor(), from: truncated, tensorDataStart: 0
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .truncatedPayload)
        }

        let nonFinite = Data([0x80, 0x7f, 0x00, 0x3f, 0x00, 0x3f])
        XCTAssertThrowsError(try GGUFTensorDecoder.decode(
            tensor(), from: nonFinite, tensorDataStart: 0
        )) {
            XCTAssertEqual($0 as? GGUFTensorDecodingError, .nonFiniteValue)
        }
    }
}
