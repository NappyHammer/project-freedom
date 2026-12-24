import XCTest
@testable import FreedomCore

final class FreedomAPIClientTests: XCTestCase {
    func testChatRequestUsesBearerHeaderAndExpectedWorkerContract() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let configuration = try FreedomAPIConfiguration(baseURL: baseURL)
        let client = FreedomAPIClient(configuration: configuration)

        let request = try client.makeChatRequest(message: "  Hello Freedom  ", firebaseIDToken: "firebase-id-token")

        XCTAssertEqual(request.url?.absoluteString, "https://freedom.example/agent/chat")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-id-token")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(object, ["message": "Hello Freedom"])
        XCTAssertFalse(request.url?.absoluteString.contains("firebase-id-token") ?? true)
    }

    func testChatRequestRejectsEmptyMessageAndMissingToken() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: baseURL))

        XCTAssertThrowsError(try client.makeChatRequest(message: "  ", firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeChatRequest(message: "hello", firebaseIDToken: ""))
    }

    func testChatRequestRejectsMessageOverWorkerLimit() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: baseURL))

        XCTAssertThrowsError(try client.makeChatRequest(message: String(repeating: "x", count: 12_001), firebaseIDToken: "token"))
    }
}
