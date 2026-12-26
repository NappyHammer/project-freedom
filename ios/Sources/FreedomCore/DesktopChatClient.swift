import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct DesktopChatResponse: Decodable, Equatable, Sendable {
    public let text: String
    public let model: String
    public let execution: String
    public let adapterId: String
}

public enum DesktopChatClientError: Error, Equatable {
    case missingChatPermission
    case invalidRequest
    case invalidResponse
    case requestFailed(Int)
}

/// Sends prompts only to a paired, certificate-pinned user-owned desktop.
/// No hosted-model fallback is attempted by this client.
public struct DesktopChatClient: Sendable {
    private let transportFactory: @Sendable (String) throws -> PinnedDesktopTransport

    public init(
        transportFactory: @escaping @Sendable (String) throws -> PinnedDesktopTransport = {
            try PinnedDesktopTransport(certificateSHA256: $0)
        }
    ) {
        self.transportFactory = transportFactory
    }

    public func makeRequest(prompt: String, device: PairedDesktopDevice) throws -> URLRequest {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf16.count <= 12_000,
              device.scopes.contains("chat.use"),
              device.endpoint.scheme?.lowercased() == "https",
              device.endpoint.host != nil else {
            if !device.scopes.contains("chat.use") {
                throw DesktopChatClientError.missingChatPermission
            }
            throw DesktopChatClientError.invalidRequest
        }
        var request = URLRequest(url: device.endpoint.appendingPathComponent("v1/chat"))
        request.httpMethod = "POST"
        request.timeoutInterval = 125
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(device.credential)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(ChatRequest(prompt: trimmed, task: "text.generate"))
        return request
    }

    public func sendMessage(_ prompt: String, using device: PairedDesktopDevice) async throws -> DesktopChatResponse {
        let request = try makeRequest(prompt: prompt, device: device)
        let transport = try transportFactory(device.certificateSHA256)
        let (data, response) = try await transport.session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw DesktopChatClientError.invalidResponse
        }
        guard http.statusCode == 200 else {
            throw DesktopChatClientError.requestFailed(http.statusCode)
        }
        return try Self.decodeResponse(data)
    }

    static func decodeResponse(_ data: Data) throws -> DesktopChatResponse {
        guard let decoded = try? JSONDecoder().decode(DesktopChatResponse.self, from: data),
              !decoded.text.isEmpty,
              decoded.text.utf16.count <= 100_000,
              decoded.model.utf16.count <= 200,
              decoded.adapterId.utf16.count <= 200,
              ["local", "user-hosted"].contains(decoded.execution) else {
            throw DesktopChatClientError.invalidResponse
        }
        return decoded
    }
}

private struct ChatRequest: Encodable {
    let prompt: String
    let task: String
}
