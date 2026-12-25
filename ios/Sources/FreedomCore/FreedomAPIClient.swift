import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif



public struct MemohChatSession: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String?
    public var displayTitle: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? "Conversation" }
}

public struct MemohSessionStatus: Decodable, Equatable, Sendable {
    public let connected: Bool
    public let connectedAt: String?
    public let baseUrl: String?
    private enum CodingKeys: String, CodingKey {
        case connected, connectedAt, baseUrl
    }
}

public struct MemohBot: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
}

public struct MemohConnector: Decodable, Equatable, Identifiable, Sendable {
    public let connectionId: String
    public let name: String?
    public let enabled: Bool
    public let status: String?
    public var id: String { connectionId }
    public var displayName: String { name.flatMap { $0.isEmpty ? nil : $0 } ?? connectionId }

    private enum CodingKeys: String, CodingKey {
        case connectionId
        case id
        case name
        case provider
        case enabled
        case status
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        connectionId = try values.decodeIfPresent(String.self, forKey: .connectionId)
            ?? values.decode(String.self, forKey: .id)
        name = try values.decodeIfPresent(String.self, forKey: .name)
            ?? values.decodeIfPresent(String.self, forKey: .provider)
        enabled = try values.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        status = try values.decodeIfPresent(String.self, forKey: .status)
    }
}

public struct MemohReauthorization: Decodable, Equatable, Sendable {
    public let authorizationUrl: URL?
    private enum CodingKeys: String, CodingKey { case authorizationUrl }
}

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
    case retry
}

public struct AgentHistoryMessage: Codable, Equatable, Sendable {
    public let role: ChatMessage.Role
    public let content: String

    public init(role: ChatMessage.Role, content: String) {
        self.role = role
        self.content = content
    }
}

public struct AgentConversationSummary: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let createdAt: String?
    public let updatedAt: String?
    public let messageCount: Int
    public var displayTitle: String {
        let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? "New chat" : String(value.prefix(64))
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

public struct AgentImageResponse: Decodable, Equatable, Sendable {
    public let model: String
    public let dataUri: String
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

    public func makeChatRequest(message: String, firebaseIDToken: String, conversationID: String? = nil) throws -> URLRequest {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf16.count <= 12_000 else { throw RequestError.invalidInput }
        let token = try validatedToken(firebaseIDToken)
        let conversation = try validatedConversationID(conversationID)
        let url = configuration.baseURL.appendingPathComponent("agent/chat")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(ChatRequest(message: trimmed, conversationId: conversation))
        return request
    }

    public func sendMessage(_ message: String, firebaseIDToken: String, conversationID: String? = nil) async throws -> AgentChatResponse {
        let request = try makeChatRequest(message: message, firebaseIDToken: firebaseIDToken, conversationID: conversationID)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(AgentChatResponse.self, from: data)
    }

    public func makeImageRequest(prompt: String, firebaseIDToken: String) throws -> URLRequest {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.utf16.count >= 3, trimmed.utf16.count <= 1_500 else { throw RequestError.invalidInput }
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("agent/image"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(ImageRequest(prompt: trimmed))
        return request
    }

    public func generateImage(prompt: String, firebaseIDToken: String) async throws -> AgentImageResponse {
        let request = try makeImageRequest(prompt: prompt, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let result = try JSONDecoder().decode(AgentImageResponse.self, from: data)
        guard result.model.utf16.count <= 200,
              result.dataUri.hasPrefix("data:image/jpeg;base64,"),
              result.dataUri.utf16.count <= 14_000_000 else {
            throw FreedomAPIError.invalidResponse
        }
        return result
    }

    public func makeDeleteConversationRequest(conversationID: String, firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        guard let conversation = try validatedConversationID(conversationID) else {
            throw RequestError.invalidInput
        }
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("agent/conversations/\\(conversation)"))
        request.httpMethod = "DELETE"
        request.setValue("Bearer \\(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func deleteConversation(conversationID: String, firebaseIDToken: String) async throws {
        let request = try makeDeleteConversationRequest(conversationID: conversationID, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func loadConversations(firebaseIDToken: String) async throws -> [AgentConversationSummary] {
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("agent/conversations"))
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(ConversationsResponse.self, from: data).conversations
    }

    public func saveHistory(_ messages: [AgentHistoryMessage], conversationID: String, firebaseIDToken: String) async throws {
        let token = try validatedToken(firebaseIDToken)
        let conversation = try validatedConversationID(conversationID)
        guard let conversation, messages.count <= 40,
              messages.allSatisfy({ $0.content.utf16.count <= 12_000 }) else {
            throw RequestError.invalidInput
        }
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("agent/history"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(HistorySaveRequest(conversationId: conversation, messages: messages))
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func loadHistory(firebaseIDToken: String, conversationID: String? = nil) async throws -> [AgentHistoryMessage] {
        let token = try validatedToken(firebaseIDToken)
        let conversation = try validatedConversationID(conversationID)
        var components = URLComponents(url: configuration.baseURL.appendingPathComponent("agent/history"), resolvingAgainstBaseURL: false)
        if let conversation { components?.queryItems = [URLQueryItem(name: "conversationId", value: conversation)] }
        guard let url = components?.url else { throw RequestError.invalidInput }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(HistoryResponse.self, from: data).messages
    }

    public func makeDeleteConversationRequest(conversationID: String, firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        guard let conversation = try validatedConversationID(conversationID) else {
            throw RequestError.invalidInput
        }
        var request = URLRequest(
            url: configuration.baseURL.appendingPathComponent("agent/conversations").appendingPathComponent(conversation)
        )
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func deleteConversation(_ conversationID: String, firebaseIDToken: String) async throws {
        let request = try makeDeleteConversationRequest(conversationID: conversationID, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func makeAccountExportRequest(firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("account/export"))
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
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
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func deleteAccountData(firebaseIDToken: String) async throws {
        let request = try makeDeleteAccountDataRequest(firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func loadMemohSessions(botID: String, firebaseIDToken: String) async throws -> [MemohChatSession] {
        let bot = try validatedResourceID(botID)
        var request = try makeMemohRequest(path: "memoh/bots/\(bot)/sessions", firebaseIDToken: firebaseIDToken)
        guard let url = request.url, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw RequestError.invalidInput }
        components.queryItems = [URLQueryItem(name: "types", value: "chat"), URLQueryItem(name: "limit", value: "30")]
        request.url = components.url
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(MemohItemsResponse<MemohChatSession>.self, from: data).items
    }

    public func createMemohSession(botID: String, title: String, firebaseIDToken: String) async throws -> MemohChatSession {
        let bot = try validatedResourceID(botID)
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf16.count <= 200 else { throw RequestError.invalidInput }
        var request = try makeMemohRequest(path: "memoh/bots/\(bot)/sessions", firebaseIDToken: firebaseIDToken)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(MemohCreateSessionBody(title: trimmed, channelType: "local", type: "chat"))
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(MemohChatSession.self, from: data)
    }

    public func loadMemohMessages(botID: String, sessionID: String, firebaseIDToken: String) async throws -> [AgentHistoryMessage] {
        let bot = try validatedResourceID(botID)
        let session = try validatedResourceID(sessionID)
        var request = try makeMemohRequest(path: "memoh/bots/\(bot)/messages", firebaseIDToken: firebaseIDToken)
        guard let url = request.url, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw RequestError.invalidInput }
        components.queryItems = [URLQueryItem(name: "session_id", value: session), URLQueryItem(name: "limit", value: "30")]
        request.url = components.url
        let (data, response) = try await self.session.data(for: request)
        try Self.validate(response: response, data: data)
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let items = root["items"] as? [[String: Any]] else { throw FreedomAPIError.invalidResponse }
        var messages: [AgentHistoryMessage] = []
        for item in items {
            guard let role = item["role"] as? String else { continue }
            if role == "user", let text = item["text"] as? String {
                messages.append(AgentHistoryMessage(role: .user, content: String(text.prefix(12_000))))
            } else if role == "assistant", let parts = item["messages"] as? [[String: Any]] {
                let text = parts.filter { ($0["type"] as? String) == "text" }
                    .compactMap { $0["content"] as? String }.joined(separator: "\n")
                if !text.isEmpty { messages.append(AgentHistoryMessage(role: .assistant, content: String(text.prefix(12_000)))) }
            }
        }
        return Array(messages.suffix(40))
    }

    public func makeMemohWebSocketTicketRequest(botID: String, firebaseIDToken: String) throws -> URLRequest {
        let bot = try validatedResourceID(botID)
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("memoh/ws-ticket"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(MemohTicketBody(botId: bot))
        return request
    }

    public func issueMemohWebSocketTicket(botID: String, firebaseIDToken: String) async throws -> String {
        let request = try makeMemohWebSocketTicketRequest(botID: botID, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let result = try JSONDecoder().decode(MemohTicketResponse.self, from: data)
        guard !result.ticket.isEmpty, result.ticket.count <= 4096,
              result.ticket.unicodeScalars.allSatisfy({
                  (48...57).contains($0.value) || (65...90).contains($0.value) ||
                  (97...122).contains($0.value) || $0.value == 45 || $0.value == 95
              }) else { throw FreedomAPIError.invalidResponse }
        return result.ticket
    }

    public func makeMemohWebSocketRequest(botID: String, ticket: String, appOrigin: String) throws -> URLRequest {
        let bot = try validatedResourceID(botID)
        guard !ticket.isEmpty, ticket.count <= 4096,
              ticket.unicodeScalars.allSatisfy({
                  (48...57).contains($0.value) || (65...90).contains($0.value) ||
                  (97...122).contains($0.value) || $0.value == 45 || $0.value == 95
              }),
              let origin = URL(string: appOrigin), origin.scheme == "https", origin.host != nil,
              origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
              origin.path.isEmpty || origin.path == "/" else { throw RequestError.invalidInput }
        var components = URLComponents(url: configuration.baseURL.appendingPathComponent("memoh/bots/\(bot)/web/ws"), resolvingAgainstBaseURL: false)
        components?.scheme = configuration.baseURL.scheme == "https" ? "wss" : "ws"
        guard let url = components?.url else { throw RequestError.invalidInput }
        var request = URLRequest(url: url)
        request.setValue(origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "Origin")
        request.httpShouldHandleCookies = false
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("freedom-chat-v1, freedom-auth.\(ticket)", forHTTPHeaderField: "Sec-WebSocket-Protocol")
        return request
    }

    public func makeMemohSessionRequest(method: String = "GET", username: String? = nil, password: String? = nil, firebaseIDToken: String) throws -> URLRequest {
        guard ["GET", "POST", "DELETE"].contains(method) else { throw RequestError.invalidInput }
        if method == "POST" {
            guard let username, !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  username.utf16.count <= 256, let password, !password.isEmpty, password.utf16.count <= 1024 else {
                throw RequestError.invalidInput
            }
        }
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent("memoh/session"))
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if method == "POST" {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(MemohLoginBody(username: username!.trimmingCharacters(in: .whitespacesAndNewlines), password: password!))
        }
        return request
    }

    public func loadMemohSession(firebaseIDToken: String) async throws -> MemohSessionStatus {
        let request = try makeMemohSessionRequest(firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(MemohSessionStatus.self, from: data)
    }

    public func connectMemoh(username: String, password: String, firebaseIDToken: String) async throws {
        let request = try makeMemohSessionRequest(method: "POST", username: username, password: password, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func disconnectMemoh(firebaseIDToken: String) async throws {
        let request = try makeMemohSessionRequest(method: "DELETE", firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func loadMemohBots(firebaseIDToken: String) async throws -> [MemohBot] {
        let request = try makeMemohRequest(path: "memoh/bots", firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(MemohItemsResponse<MemohBot>.self, from: data).items
    }

    public func loadMemohConnectors(botID: String, firebaseIDToken: String) async throws -> [MemohConnector] {
        let request = try makeMemohRequest(path: "memoh/bots/\(try validatedResourceID(botID))/connectors", firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(MemohItemsResponse<MemohConnector>.self, from: data).items
    }

    public func setMemohConnector(botID: String, connectionID: String, enabled: Bool, firebaseIDToken: String) async throws {
        let path = "memoh/bots/\(try validatedResourceID(botID))/connectors/\(try validatedResourceID(connectionID))"
        var request = try makeMemohRequest(path: path, firebaseIDToken: firebaseIDToken)
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(MemohConnectorUpdate(enabled: enabled))
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func makeRemoveMemohConnectorRequest(botID: String, connectionID: String, firebaseIDToken: String) throws -> URLRequest {
        let path = "memoh/bots/\(try validatedResourceID(botID))/connectors/\(try validatedResourceID(connectionID))"
        var request = try makeMemohRequest(path: path, firebaseIDToken: firebaseIDToken)
        request.httpMethod = "DELETE"
        return request
    }

    public func removeMemohConnector(botID: String, connectionID: String, firebaseIDToken: String) async throws {
        let request = try makeRemoveMemohConnectorRequest(botID: botID, connectionID: connectionID, firebaseIDToken: firebaseIDToken)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
    }

    public func reauthorizeMemohConnector(botID: String, connectionID: String, firebaseIDToken: String) async throws -> URL? {
        let path = "memoh/bots/\(try validatedResourceID(botID))/connectors/\(try validatedResourceID(connectionID))/reauth"
        var request = try makeMemohRequest(path: path, firebaseIDToken: firebaseIDToken)
        request.httpMethod = "POST"
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let result = try decoder.decode(MemohReauthorization.self, from: data)
        guard let url = result.authorizationUrl, url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil else { return nil }
        return url
    }

    private func makeMemohRequest(path: String, firebaseIDToken: String) throws -> URLRequest {
        let token = try validatedToken(firebaseIDToken)
        var request = URLRequest(url: configuration.baseURL.appendingPathComponent(path))
        request.httpMethod = "GET"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    private func validatedResourceID(_ value: String) throws -> String {
        guard !value.isEmpty, value.count <= 128,
              value.unicodeScalars.allSatisfy({
                  (48...57).contains($0.value) || (65...90).contains($0.value) ||
                  (97...122).contains($0.value) || $0.value == 45 || $0.value == 95
              }) else { throw RequestError.invalidInput }
        return value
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

    private func validatedConversationID(_ value: String?) throws -> String? {
        guard let value else { return nil }
        guard !value.isEmpty, value.count <= 64,
              value.unicodeScalars.allSatisfy({
                  (48...57).contains($0.value) || (65...90).contains($0.value) ||
                  (97...122).contains($0.value) || $0.value == 45 || $0.value == 95
              }) else { throw RequestError.invalidInput }
        return value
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

    private struct MemohCreateSessionBody: Encodable {
        let title: String
        let channelType: String
        let type: String
        enum CodingKeys: String, CodingKey { case title, channelType = "channel_type", type }
    }
    private struct MemohTicketBody: Encodable { let botId: String }
    private struct MemohTicketResponse: Decodable { let ticket: String }
    private struct MemohLoginBody: Encodable { let username: String; let password: String }
    private struct MemohConnectorUpdate: Encodable { let enabled: Bool }
    private struct MemohItemsResponse<Item: Decodable>: Decodable { let items: [Item] }
    private struct ImageRequest: Encodable { let prompt: String }
    private struct ChatRequest: Encodable { let message: String; let conversationId: String? }
    private struct ConversationsResponse: Decodable { let conversations: [AgentConversationSummary] }
    private struct HistorySaveRequest: Encodable { let conversationId: String; let messages: [AgentHistoryMessage] }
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
