import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif


/// A user-owned background task. The server strips internal lease and approval data.
public struct FreedomTask: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let details: String
    public let status: String
    public let createdAt: String
    public let approvedAt: String?
    public let completedAt: String?
    public let output: String?
    public let lastError: String?
    public let attempts: Int?

    private enum CodingKeys: String, CodingKey {
        case id, title, details, status, createdAt, approvedAt, completedAt, output, lastError, attempts
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = try values.decode(String.self, forKey: .title)
        details = try values.decodeIfPresent(String.self, forKey: .details) ?? ""
        status = try values.decode(String.self, forKey: .status)
        createdAt = try values.decode(String.self, forKey: .createdAt)
        approvedAt = try values.decodeIfPresent(String.self, forKey: .approvedAt)
        completedAt = try values.decodeIfPresent(String.self, forKey: .completedAt)
        output = try values.decodeIfPresent(String.self, forKey: .output)
        lastError = try values.decodeIfPresent(String.self, forKey: .lastError)
        attempts = try values.decodeIfPresent(Int.self, forKey: .attempts)
    }
}

public enum FreedomTaskAction: String, Sendable {
    case approve
    case cancel
}

public struct AgentHistoryMessage: Codable, Equatable, Sendable {
    public let role: ChatMessage.Role
    public let content: String

    public init(role: ChatMessage.Role, content: String) {
        self.role = role
        self.content = content
    }
}

public struct AgentChatResponse: Decodable, Equatable, Sendable {
    public let reply: String
    public let model: String?
    public let sources: [AgentSource]
    public let inferenceFailed: Bool

    public init(reply: String, model: String? = nil, sources: [AgentSource] = [], inferenceFailed: Bool = false) {
        self.reply = reply
        self.model = model
        self.sources = sources
        self.inferenceFailed = inferenceFailed
    }
}

public struct AgentSource: Decodable, Equatable, Sendable {
    public let title: String
    public let url: URL
    public let snippet: String?
}

public enum FreedomAPIError: Error, Equatable {
    case invalidResponse
    case httpStatus(Int, message: String?)
}

/// Minimal authenticated client for the verified Cloudflare Worker contract.
/// Firebase ID tokens are passed per request and are never persisted by this type.
public struct FreedomAPIClient: Sendable {
    private let configuration: FreedomAPIConfiguration
    private let session: URLSession

    public init(configuration: FreedomAPIConfiguration, session: URLSession = .shared) {
        self.configuration = configuration
        self.session = session
    }

    public func makeChatRequest(message: String, firebaseIDToken: String) throws -> URLRequest {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf16.count <= 12_000 else { throw RequestError.invalidInput }
        let token = try validatedToken(firebaseIDToken)
        let url = configuration.baseURL.appendingPathComponent("agent/chat")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(ChatRequest(message: trimmed))
        return request
    }

    public func sendMessage(_ message: String, firebaseIDToken: String) async throws -> AgentChatResponse {
        let request = try makeChatRequest(message: message, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(AgentChatResponse.self, from: data)
    }

    public func loadHistory(firebaseIDToken: String) async throws -> [AgentHistoryMessage] {
        let token = try validatedToken(firebaseIDToken)
        let url = configuration.baseURL.appendingPathComponent("agent/history")
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(HistoryResponse.self, from: data).messages
    }

    public func makeAccountExportRequest(firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("account/export"))
        request.httpMethod = "GET"
        request.setValue("Bearer \\(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func exportAccountData(firebaseIDToken: String) async throws -> Data {
        let request = try makeAccountExportRequest(firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return data
    }

    public func makeDeleteAccountDataRequest(firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("account/data"))
        request.httpMethod = "DELETE"
        request.setValue("Bearer \\(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func deleteAccountData(firebaseIDToken: String) async throws {
        let request = try makeDeleteAccountDataRequest(firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }
    public func makeActionsRequest(firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("actions"))
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func loadActions(firebaseIDToken: String) async throws -> [FreedomAction] {
        let request = try makeActionsRequest(firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(ActionsResponse.self, from: data).actions
    }

    public func makeActionOperationRequest(
        actionID: String,
        operation: FreedomActionOperation,
        explicitConfirmation: Bool = false,
        firebaseIDToken: String
    ) throws -> URLRequest {
        guard !actionID.isEmpty, actionID.count <= 128,
              actionID.unicodeScalars.allSatisfy({
                  (48...57).contains($0.value) || (65...90).contains($0.value) ||
                  (97...122).contains($0.value) || $0.value == 45 || $0.value == 95
              }) else { throw RequestError.invalidInput }
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(
            url: configuration.baseURL
                .appendingPathComponent("actions")
                .appendingPathComponent(actionID)
                .appendingPathComponent(operation.rawValue)
        )
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if operation == .approve {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(ActionApprovalBody(explicitConfirmation: explicitConfirmation))
        }
        return request
    }

    public func performAction(
        actionID: String,
        operation: FreedomActionOperation,
        explicitConfirmation: Bool = false,
        firebaseIDToken: String
    ) async throws -> FreedomAction {
        let request = try makeActionOperationRequest(
            actionID: actionID, operation: operation,
            explicitConfirmation: explicitConfirmation, firebaseIDToken: firebaseIDToken
        )
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(ActionResponse.self, from: data).action
    }

    public func makeTasksRequest(firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        let url = configuration.baseURL.appendingPathComponent("tasks")
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func makeCreateTaskRequest(title: String, details: String = "", firebaseIDToken: String, idempotencyKey: String) throws -> URLRequest {
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let validKey = !idempotencyKey.isEmpty && idempotencyKey.count <= 128 &&
            idempotencyKey.unicodeScalars.allSatisfy { $0.value >= 33 && $0.value <= 126 }
        guard !trimmedTitle.isEmpty, trimmedTitle.utf16.count <= 200,
              details.utf16.count <= 5_000, validKey else { throw RequestError.invalidInput }
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("tasks"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key")
        request.httpBody = try JSONEncoder().encode(CreateTaskBody(title: trimmedTitle, details: details))
        return request
    }

    public func makeTaskActionRequest(taskID: String, action: FreedomTaskAction, firebaseIDToken: String) throws -> URLRequest {
        guard !taskID.isEmpty, taskID.count <= 128,
              taskID.unicodeScalars.allSatisfy({ (48...57).contains($0.value) || (65...90).contains($0.value) || (97...122).contains($0.value) || $0.value == 45 || $0.value == 95 }) else {
            throw RequestError.invalidInput
        }
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("tasks").appendingPathComponent(taskID).appendingPathComponent(action.rawValue))
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func loadTasks(firebaseIDToken: String) async throws -> [FreedomTask] {
        let request = try makeTasksRequest(firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(TasksResponse.self, from: data).tasks
    }

    public func createTask(title: String, details: String = "", firebaseIDToken: String, idempotencyKey: String = UUID().uuidString) async throws -> FreedomTask {
        let request = try makeCreateTaskRequest(title: title, details: details, firebaseIDToken: firebaseIDToken, idempotencyKey: idempotencyKey)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(TaskResponse.self, from: data).task
    }

    public func performTaskAction(taskID: String, action: FreedomTaskAction, firebaseIDToken: String) async throws -> FreedomTask {
        let request = try makeTaskActionRequest(taskID: taskID, action: action, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(TaskResponse.self, from: data).task
    }

    private func validatedToken(_ token: String) throws -> String {
        guard !token.isEmpty, token.unicodeScalars.allSatisfy({ $0.value >= 33 && $0.value <= 126 }) else {
            throw RequestError.invalidInput
        }
        return token
    }

    private static func validate(response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else {
            throw FreedomAPIError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            let payload = try? JSONDecoder().decode(ErrorResponse.self, from: data)
            throw FreedomAPIError.httpStatus(http.statusCode, message: payload?.error)
        }
    }

    private struct ChatRequest: Encodable { let message: String }
    private struct CreateTaskBody: Encodable { let title: String; let details: String }
    private struct HistoryResponse: Decodable { let messages: [AgentHistoryMessage] }
    private struct TasksResponse: Decodable { let tasks: [FreedomTask] }
    private struct TaskResponse: Decodable { let task: FreedomTask }
    private struct ActionsResponse: Decodable { let actions: [FreedomAction] }
    private struct ActionResponse: Decodable { let action: FreedomAction }
    private struct ActionApprovalBody: Encodable { let explicitConfirmation: Bool }
    private struct ErrorResponse: Decodable { let error: String? }

    public enum RequestError: Error, Equatable {
        case invalidInput
    }
}
