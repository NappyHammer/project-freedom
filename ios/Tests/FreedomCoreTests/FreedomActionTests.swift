import XCTest
@testable import FreedomCore

final class FreedomActionTests: XCTestCase {
    func testDecodesFlattenedReadOnlyActionResponse() throws {
        let data = Data("""
        {
          "id":"action-123",
          "tool":"web.search",
          "target":"public web",
          "parameters":{"query":"Swift concurrency","limit":5,"safe":true,"filters":null},
          "scopes":["web.search"],
          "risk":"read_only",
          "expiresAt":"2026-12-25T02:00:00.000Z",
          "status":"awaiting_approval",
          "createdAt":"2026-12-25T01:00:00.000Z"
        }
        """.utf8)
        let action = try JSONDecoder().decode(FreedomAction.self, from: data)
        XCTAssertEqual(action.id, "action-123")
        XCTAssertEqual(action.tool, "web.search")
        XCTAssertEqual(action.parameters["query"], .string("Swift concurrency"))
        XCTAssertEqual(action.parameters["limit"], .number(5))
        XCTAssertEqual(action.parameters["safe"], .bool(true))
        XCTAssertEqual(action.parameters["filters"], .null)
        XCTAssertEqual(action.status, "awaiting_approval")
    }

    func testRejectsMalformedActionWithoutRequiredFields() {
        let data = Data(#"{"id":"missing-tool"}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(FreedomAction.self, from: data))
    }
}
