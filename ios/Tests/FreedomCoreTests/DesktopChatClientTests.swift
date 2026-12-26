import XCTest
@testable import FreedomCore

final class DesktopChatClientTests: XCTestCase {
    private let fingerprint = String(repeating: "ab", count: 32)

    private func device(scopes: [String] = ["chat.use", "models.list"]) throws -> PairedDesktopDevice {
        try PairedDesktopDevice(
            id: "desktop-1",
            name: "My workstation",
            endpoint: XCTUnwrap(URL(string: "https://192.168.1.20:8765")),
            certificateSHA256: fingerprint,
            credential: String(repeating: "x", count: 48),
            scopes: scopes
        )
    }

    func testRequestUsesOnlyPairedDesktopAndScopedCredential() throws {
        let request = try DesktopChatClient().makeRequest(prompt: "Hello Freedom", device: device())
        XCTAssertEqual(request.url?.absoluteString, "https://192.168.1.20:8765/v1/chat")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + String(repeating: "x", count: 48))
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let body = try XCTUnwrap(request.httpBody)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json["prompt"], "Hello Freedom")
        XCTAssertEqual(json["task"], "text.generate")
        XCTAssertEqual(json.count, 2)
    }

    func testRequestRejectsDeviceWithoutChatScope() throws {
        XCTAssertThrowsError(try DesktopChatClient().makeRequest(
            prompt: "Hello", device: device(scopes: ["models.list"])
        )) { error in
            XCTAssertEqual(error as? DesktopChatClientError, .missingChatPermission)
        }
    }

    func testRequestRejectsEmptyAndOversizedPrompts() throws {
        let client = DesktopChatClient()
        XCTAssertThrowsError(try client.makeRequest(prompt: "  ", device: device()))
        XCTAssertThrowsError(try client.makeRequest(prompt: String(repeating: "x", count: 12_001), device: device()))
    }

    func testResponseRejectsHostedExecution() throws {
        let data = Data(#"{"text":"answer","model":"remote","execution":"hosted","adapterId":"unexpected"}"#.utf8)
        XCTAssertThrowsError(try DesktopChatClient.decodeResponse(data)) { error in
            XCTAssertEqual(error as? DesktopChatClientError, .invalidResponse)
        }
    }

    func testResponseAcceptsOnlyLocalExecution() throws {
        let data = Data(#"{"text":"answer","model":"local-model","execution":"user-hosted","adapterId":"local.openai-compatible"}"#.utf8)
        let response = try DesktopChatClient.decodeResponse(data)
        XCTAssertEqual(response.text, "answer")
        XCTAssertEqual(response.execution, "user-hosted")
    }
}
