import XCTest
@testable import FreedomCore

final class DesktopPairingQRPayloadTests: XCTestCase {
    private let session = String(repeating: "s", count: 24)
    private let code = String(repeating: "c", count: 24)
    private let fingerprint = String(repeating: "ab", count: 32)

    func testParsesLocalDesktopQRAndExtractsAllPairingFields() throws {
        let url = try XCTUnwrap(URL(string: "https://192.168.1.20:8765/connect#pair=\(session).\(code).\(fingerprint)"))
        let payload = try DesktopPairingQRPayload(url: url)
        XCTAssertEqual(payload.endpoint.absoluteString, "https://192.168.1.20:8765")
        XCTAssertEqual(payload.sessionID, session)
        XCTAssertEqual(payload.code, code)
        XCTAssertEqual(payload.certificateSHA256, fingerprint)
    }

    func testRejectsPublicAndNonHTTPSHosts() throws {
        let publicURL = try XCTUnwrap(URL(string: "https://8.8.8.8:8765/connect#pair=\(session).\(code).\(fingerprint)"))
        XCTAssertThrowsError(try DesktopPairingQRPayload(url: publicURL)) {
            XCTAssertEqual($0 as? DesktopPairingQRPayloadError, .nonLocalAddress)
        }
        let httpURL = try XCTUnwrap(URL(string: "http://192.168.1.20:8765/connect#pair=\(session).\(code).\(fingerprint)"))
        XCTAssertThrowsError(try DesktopPairingQRPayload(url: httpURL))
    }

    func testRejectsWrongPathMissingPinAndMalformedPairingValues() throws {
        let wrongPath = try XCTUnwrap(URL(string: "https://192.168.1.20:8765/other#pair=\(session).\(code).\(fingerprint)"))
        XCTAssertThrowsError(try DesktopPairingQRPayload(url: wrongPath))
        let noPin = try XCTUnwrap(URL(string: "https://192.168.1.20:8765/connect#pair=\(session).\(code)"))
        XCTAssertThrowsError(try DesktopPairingQRPayload(url: noPin))
        let badToken = try XCTUnwrap(URL(string: "https://192.168.1.20:8765/connect#pair=short.\(code).\(fingerprint)"))
        XCTAssertThrowsError(try DesktopPairingQRPayload(url: badToken))
    }
}
