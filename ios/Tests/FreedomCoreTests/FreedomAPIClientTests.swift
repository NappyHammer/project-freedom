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
        XCTAssertThrowsError(try client.makeChatRequest(message: "hello", firebaseIDToken: "token\rforged"))
        XCTAssertThrowsError(try client.makeChatRequest(message: "hello", firebaseIDToken: "token with spaces"))
    }

    func testChatRequestRejectsMessageOverWorkerLimit() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: baseURL))

        XCTAssertThrowsError(try client.makeChatRequest(message: String(repeating: "x", count: 12_001), firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeChatRequest(message: String(repeating: "😀", count: 6_001), firebaseIDToken: "token"))
    }

    func testTaskListUsesAuthenticatedWorkerContract() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: baseURL))
        let request = try client.makeTasksRequest(firebaseIDToken: "firebase-id-token")

        XCTAssertEqual(request.url?.absoluteString, "https://freedom.example/tasks")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-id-token")
    }

    func testCreateTaskUsesIdempotencyKeyAndExpectedPayload() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: baseURL))
        let request = try client.makeCreateTaskRequest(
            title: "  Research this  ",
            details: "Compare reliable sources.",
            firebaseIDToken: "firebase-id-token",
            idempotencyKey: "request-123"
        )

        XCTAssertEqual(request.url?.absoluteString, "https://freedom.example/tasks")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-id-token")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Idempotency-Key"), "request-123")
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(object, ["title": "Research this", "details": "Compare reliable sources."])
    }

    func testCreateTaskRejectsInvalidInputAndIdempotencyKey() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: baseURL))
        XCTAssertThrowsError(try client.makeCreateTaskRequest(title: " ", firebaseIDToken: "token", idempotencyKey: "key"))
        XCTAssertThrowsError(try client.makeCreateTaskRequest(title: String(repeating: "x", count: 201), firebaseIDToken: "token", idempotencyKey: "key"))
        XCTAssertThrowsError(try client.makeCreateTaskRequest(title: String(repeating: "😀", count: 101), firebaseIDToken: "token", idempotencyKey: "key"))
        XCTAssertThrowsError(try client.makeCreateTaskRequest(title: "valid", details: String(repeating: "x", count: 5_001), firebaseIDToken: "token", idempotencyKey: "key"))
        XCTAssertThrowsError(try client.makeCreateTaskRequest(title: "valid", details: String(repeating: "😀", count: 2_501), firebaseIDToken: "token", idempotencyKey: "key"))
        XCTAssertThrowsError(try client.makeCreateTaskRequest(title: "valid", firebaseIDToken: "token", idempotencyKey: "bad key"))
        XCTAssertThrowsError(try client.makeCreateTaskRequest(title: "valid", firebaseIDToken: "token", idempotencyKey: String(repeating: "x", count: 129)))
    }

    func testTaskActionsAreAuthenticatedAndRestrictTaskIDs() throws {
        let baseURL = try XCTUnwrap(URL(string: "https://freedom.example"))
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: baseURL))
        let approve = try client.makeTaskActionRequest(taskID: "task-123", action: .approve, firebaseIDToken: "token")
        let cancel = try client.makeTaskActionRequest(taskID: "task-123", action: .cancel, firebaseIDToken: "token")

        XCTAssertEqual(approve.url?.absoluteString, "https://freedom.example/tasks/task-123/approve")
        XCTAssertEqual(approve.httpMethod, "POST")
        XCTAssertEqual(approve.value(forHTTPHeaderField: "Authorization"), "Bearer token")
        XCTAssertEqual(cancel.url?.absoluteString, "https://freedom.example/tasks/task-123/cancel")
        XCTAssertThrowsError(try client.makeTaskActionRequest(taskID: "../account", action: .approve, firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeTaskActionRequest(taskID: "task/123", action: .approve, firebaseIDToken: "token"))
    }

    func testActionListAndApprovalRequestsUseAuthenticatedWorkerContract() throws {\n        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))\n        let list = try client.makeActionsRequest(firebaseIDToken: "firebase-token")\n        XCTAssertEqual(list.url?.absoluteString, "https://freedom.example/actions")\n        XCTAssertEqual(list.httpMethod, "GET")\n        XCTAssertEqual(list.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")\n\n        let approve = try client.makeActionOperationRequest(actionID: "action-123", operation: .approve, explicitConfirmation: true, firebaseIDToken: "firebase-token")\n        XCTAssertEqual(approve.url?.absoluteString, "https://freedom.example/actions/action-123/approve")\n        XCTAssertEqual(approve.httpMethod, "POST")\n        XCTAssertEqual(approve.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")\n        let body = try XCTUnwrap(approve.httpBody)\n        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Bool])\n        XCTAssertEqual(object, ["explicitConfirmation": true])\n\n        let cancel = try client.makeActionOperationRequest(actionID: "action-123", operation: .cancel, firebaseIDToken: "firebase-token")\n        XCTAssertEqual(cancel.url?.absoluteString, "https://freedom.example/actions/action-123/cancel")\n        XCTAssertNil(cancel.httpBody)\n    }\n\n    func testActionRequestsRejectUnsafeIDsAndInvalidTokens() throws {\n        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))\n        XCTAssertThrowsError(try client.makeActionOperationRequest(actionID: "../account", operation: .approve, firebaseIDToken: "token"))\n        XCTAssertThrowsError(try client.makeActionOperationRequest(actionID: "action/123", operation: .cancel, firebaseIDToken: "token"))\n        XCTAssertThrowsError(try client.makeActionsRequest(firebaseIDToken: "token with spaces"))\n    }\n    func testFreedomTaskDecodesPublicWorkerTaskFields() throws {
        let json = """
        {
          "id": "task-123",
          "title": "Research",
          "details": "Compare sources",
          "status": "awaiting_approval",
          "createdAt": "2026-12-24T12:00:00.000Z",
          "approvedAt": null,
          "completedAt": null
        }
        """.data(using: .utf8)!
        let task = try JSONDecoder().decode(FreedomTask.self, from: json)
        XCTAssertEqual(task.id, "task-123")
        XCTAssertEqual(task.title, "Research")
        XCTAssertEqual(task.details, "Compare sources")
        XCTAssertEqual(task.status, "awaiting_approval")
        XCTAssertNil(task.output)
    }

    func testFreedomTaskDefaultsMissingLegacyDetailsToEmptyString() throws {
        let json = """
        {
          "id": "legacy-task",
          "title": "Older task",
          "status": "awaiting_approval",
          "createdAt": "2026-12-24T12:00:00.000Z"
        }
        """.data(using: .utf8)!
        let task = try JSONDecoder().decode(FreedomTask.self, from: json)
        XCTAssertEqual(task.details, "")
    }
}
