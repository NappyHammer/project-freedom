import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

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
        guard !trimmed.isEmpty, trimmed.count <= 12_000,
              !firebaseIDToken.isEmpty, !firebaseIDToken.contains("\n") else {
            throw RequestError.invalidInput
        }
        let url = configuration.baseURL.appendingPathComponent("agent/chat")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(firebaseIDToken)", forHTTPHeaderField: "Authorization")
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
        guard !firebaseIDToken.isEmpty, !firebaseIDToken.contains("\n") else {
            throw RequestError.invalidInput
        }
        let url = configuration.baseURL.appendingPathComponent("agent/history")
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(firebaseIDToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(HistoryResponse.self, from: data).messages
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
    private struct HistoryResponse: Decodable { let messages: [AgentHistoryMessage] }
    private struct ErrorResponse: Decodable { let error: String? }

    public enum RequestError: Error, Equatable {
        case invalidInput
    }
}
