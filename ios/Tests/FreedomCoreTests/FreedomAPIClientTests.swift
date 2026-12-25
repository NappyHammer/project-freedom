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

    func testChatRequestSupportsValidatedConversationIDs() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        let request = try client.makeChatRequest(message: "Hello", firebaseIDToken: "token", conversationID: "thread_123")
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(object, ["message": "Hello", "conversationId": "thread_123"])
        XCTAssertThrowsError(try client.makeChatRequest(message: "Hello", firebaseIDToken: "token", conversationID: "../other-user"))
        XCTAssertThrowsError(try client.makeChatRequest(message: "Hello", firebaseIDToken: "token", conversationID: String(repeating: "x", count: 65)))
    }

    func testDeleteConversationRequestUsesAuthenticatedValidatedRoute() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        let request = try client.makeDeleteConversationRequest(conversationID: "thread_123", firebaseIDToken: "token")
        XCTAssertEqual(request.url?.absoluteString, "https://freedom.example/agent/conversations/thread_123")
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer token")
        XCTAssertThrowsError(try client.makeDeleteConversationRequest(conversationID: "../account", firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeDeleteConversationRequest(conversationID: String(repeating: "x", count: 65), firebaseIDToken: "token"))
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
        let retry = try client.makeTaskActionRequest(taskID: "task-123", action: .retry, firebaseIDToken: "token")

        XCTAssertEqual(approve.url?.absoluteString, "https://freedom.example/tasks/task-123/approve")
        XCTAssertEqual(approve.httpMethod, "POST")
        XCTAssertEqual(approve.value(forHTTPHeaderField: "Authorization"), "Bearer token")
        XCTAssertEqual(cancel.url?.absoluteString, "https://freedom.example/tasks/task-123/cancel")
        XCTAssertEqual(retry.url?.absoluteString, "https://freedom.example/tasks/task-123/retry")
        XCTAssertEqual(retry.httpMethod, "POST")
        XCTAssertEqual(retry.value(forHTTPHeaderField: "Authorization"), "Bearer token")
        XCTAssertThrowsError(try client.makeTaskActionRequest(taskID: "../account", action: .approve, firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeTaskActionRequest(taskID: "task/123", action: .approve, firebaseIDToken: "token"))
    }

    func testActionListAndApprovalRequestsUseAuthenticatedWorkerContract() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        let list = try client.makeActionsRequest(firebaseIDToken: "firebase-token")
        XCTAssertEqual(list.url?.absoluteString, "https://freedom.example/actions")
        XCTAssertEqual(list.httpMethod, "GET")
        XCTAssertEqual(list.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")

        let approve = try client.makeActionOperationRequest(actionID: "action-123", operation: .approve, explicitConfirmation: true, firebaseIDToken: "firebase-token")
        XCTAssertEqual(approve.url?.absoluteString, "https://freedom.example/actions/action-123/approve")
        XCTAssertEqual(approve.httpMethod, "POST")
        XCTAssertEqual(approve.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")
        let body = try XCTUnwrap(approve.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Bool])
        XCTAssertEqual(object, ["explicitConfirmation": true])

        let cancel = try client.makeActionOperationRequest(actionID: "action-123", operation: .cancel, firebaseIDToken: "firebase-token")
        XCTAssertEqual(cancel.url?.absoluteString, "https://freedom.example/actions/action-123/cancel")
        XCTAssertNil(cancel.httpBody)
    }

    func testActionRequestsRejectUnsafeIDsAndInvalidTokens() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        XCTAssertThrowsError(try client.makeActionOperationRequest(actionID: "../account", operation: .approve, firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeActionOperationRequest(actionID: "action/123", operation: .cancel, firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeActionsRequest(firebaseIDToken: "token with spaces"))
    }
    func testAccountExportAndDeletionRequestsAreAuthenticated() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        let export = try client.makeAccountExportRequest(firebaseIDToken: "firebase-token")
        XCTAssertEqual(export.url?.absoluteString, "https://freedom.example/account/export")
        XCTAssertEqual(export.httpMethod, "GET")
        XCTAssertEqual(export.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")

        let deletion = try client.makeDeleteAccountDataRequest(firebaseIDToken: "firebase-token")
        XCTAssertEqual(deletion.url?.absoluteString, "https://freedom.example/account/data")
        XCTAssertEqual(deletion.httpMethod, "DELETE")
        XCTAssertEqual(deletion.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")
        XCTAssertNil(deletion.httpBody)
    }

    func testAccountDataRequestsRejectInvalidTokens() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        XCTAssertThrowsError(try client.makeAccountExportRequest(firebaseIDToken: ""))
        XCTAssertThrowsError(try client.makeDeleteAccountDataRequest(firebaseIDToken: "token with spaces"))
    }
    func testMemohSessionRequestsUseAuthenticatedWorkerContract() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        let status = try client.makeMemohSessionRequest(firebaseIDToken: "firebase-token")
        XCTAssertEqual(status.url?.absoluteString, "https://freedom.example/memoh/session")
        XCTAssertEqual(status.httpMethod, "GET")
        XCTAssertEqual(status.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")

        let login = try client.makeMemohSessionRequest(method: "POST", username: "alice", password: "secret", firebaseIDToken: "firebase-token")
        XCTAssertEqual(login.httpMethod, "POST")
        let payload = try XCTUnwrap(login.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: payload) as? [String: String])
        XCTAssertEqual(object, ["username": "alice", "password": "secret"])

        let disconnect = try client.makeMemohSessionRequest(method: "DELETE", firebaseIDToken: "firebase-token")
        XCTAssertEqual(disconnect.httpMethod, "DELETE")
        XCTAssertNil(disconnect.httpBody)
    }

    func testMemohSessionRequestRejectsInvalidCredentialsAndMethods() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        XCTAssertThrowsError(try client.makeMemohSessionRequest(method: "PUT", firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeMemohSessionRequest(method: "POST", username: " ", password: "secret", firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeMemohSessionRequest(method: "POST", username: "alice", password: "", firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeMemohSessionRequest(firebaseIDToken: "token with spaces"))
    }

    func testMemohConnectorRemovalUsesAuthenticatedDeleteContract() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example/api"))))
        let request = try client.makeRemoveMemohConnectorRequest(
            botID: "bot-1",
            connectionID: "connector_2",
            firebaseIDToken: "firebase-token"
        )
        XCTAssertEqual(request.url?.absoluteString, "https://freedom.example/api/memoh/bots/bot-1/connectors/connector_2")
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")
    }

    func testMemohConnectorRemovalRejectsUnsafeIdentifiersAndTokens() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        XCTAssertThrowsError(try client.makeRemoveMemohConnectorRequest(
            botID: "../bot", connectionID: "connector", firebaseIDToken: "token"
        ))
        XCTAssertThrowsError(try client.makeRemoveMemohConnectorRequest(
            botID: "bot", connectionID: "connector/../../other", firebaseIDToken: "token"
        ))
        XCTAssertThrowsError(try client.makeRemoveMemohConnectorRequest(
            botID: "bot", connectionID: "connector", firebaseIDToken: "token with spaces"
        ))
    }

    func testMemohModelsDecodeWorkerConnectorContract() throws {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let session = try decoder.decode(MemohSessionStatus.self, from: Data(#"{"connected":true,"connectedAt":"2026-12-24T12:00:00.000Z","baseUrl":"https://memoh.example/api"}"#.utf8))
        XCTAssertTrue(session.connected)
        XCTAssertEqual(session.baseUrl, "https://memoh.example/api")

        let bots = try decoder.decode(MemohItemsResponseForTests<MemohBot>.self, from: Data(#"{"items":[{"id":"bot-1","name":"Test bot"}]}"#.utf8))
        XCTAssertEqual(bots.items.first?.id, "bot-1")

        let connectors = try decoder.decode(MemohItemsResponseForTestsConnector.self, from: Data(#"{"items":[{"connection_id":"conn-1","enabled":true}]}"#.utf8))
        XCTAssertEqual(connectors.items.first?.connectionId, "conn-1")
        XCTAssertTrue(connectors.items.first?.enabled ?? false)
    }

    func testImageGenerationRequestUsesAuthenticatedWorkerContract() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        let request = try client.makeImageRequest(prompt: "  A red fox in a snowy forest  ", firebaseIDToken: "firebase-token")
        XCTAssertEqual(request.url?.absoluteString, "https://freedom.example/agent/image")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")
        let payload = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: payload) as? [String: String])
        XCTAssertEqual(object, ["prompt": "A red fox in a snowy forest"])
    }

    func testImageGenerationRejectsInvalidPromptAndToken() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        XCTAssertThrowsError(try client.makeImageRequest(prompt: "  ", firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeImageRequest(prompt: String(repeating: "x", count: 1_501), firebaseIDToken: "token"))
        XCTAssertThrowsError(try client.makeImageRequest(prompt: "valid prompt", firebaseIDToken: "token with spaces"))
    }

    func testImageGenerationResponseDecodes() throws {
        let json = #"{"model":"@cf/black-forest-labs/flux-1-schnell","dataUri":"data:image/jpeg;base64,aGVsbG8="}"#.data(using: .utf8)!
        let response = try JSONDecoder().decode(AgentImageResponse.self, from: json)
        XCTAssertEqual(response.model, "@cf/black-forest-labs/flux-1-schnell")
        XCTAssertEqual(response.dataUri, "data:image/jpeg;base64,aGVsbG8=")
    }

    func testMemohWebSocketTicketRequestUsesAuthenticatedWorkerContract() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        let request = try client.makeMemohWebSocketTicketRequest(botID: "bot-1", firebaseIDToken: "firebase-token")
        XCTAssertEqual(request.url?.absoluteString, "https://freedom.example/memoh/ws-ticket")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer firebase-token")
        let payload = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: payload) as? [String: String])
        XCTAssertEqual(object, ["botId": "bot-1"])
    }

    func testMemohWebSocketRequestUsesSingleUseTicketAndConfiguredOrigin() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example/api"))))
        let request = try client.makeMemohWebSocketRequest(
            botID: "bot-1",
            ticket: "encrypted_ticket-123",
            appOrigin: "https://nappyhammer.github.io/"
        )
        XCTAssertEqual(request.url?.absoluteString, "wss://freedom.example/api/memoh/bots/bot-1/web/ws")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://nappyhammer.github.io")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Sec-WebSocket-Protocol"), "freedom-chat-v1, freedom-auth.encrypted_ticket-123")
        XCTAssertFalse(request.url?.absoluteString.contains("encrypted_ticket") ?? true)
    }

    func testMemohWebSocketRequestRejectsUnsafeBotTicketAndOrigin() throws {
        let client = FreedomAPIClient(configuration: try FreedomAPIConfiguration(baseURL: XCTUnwrap(URL(string: "https://freedom.example"))))
        XCTAssertThrowsError(try client.makeMemohWebSocketRequest(botID: "../bot", ticket: "ticket", appOrigin: "https://nappyhammer.github.io"))
        XCTAssertThrowsError(try client.makeMemohWebSocketRequest(botID: "bot-1", ticket: "bad ticket", appOrigin: "https://nappyhammer.github.io"))
        XCTAssertThrowsError(try client.makeMemohWebSocketRequest(botID: "bot-1", ticket: "ticket", appOrigin: "http://nappyhammer.github.io"))
        XCTAssertThrowsError(try client.makeMemohWebSocketRequest(botID: "bot-1", ticket: "ticket", appOrigin: "https://user:pass@nappyhammer.github.io"))
    }

    func testMemohChatSessionDecodesWorkerResponse() throws {
        let session = try JSONDecoder().decode(MemohChatSession.self, from: Data(#"{"id":"session-1","title":"My conversation"}"#.utf8))
        XCTAssertEqual(session.id, "session-1")
        XCTAssertEqual(session.displayTitle, "My conversation")
    }

    func testFreedomTaskDecodesPublicWorkerTaskFields() throws {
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

private struct MemohItemsResponseForTests<Item: Decodable>: Decodable { let items: [Item] }
private typealias MemohItemsResponseForTestsConnector = MemohItemsResponseForTests<MemohConnector>
