import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Security)
import Security
#endif

public struct PocketPalConfiguration: Equatable, Sendable {
    public let baseURL: URL

    public init(baseURL: URL) throws {
        guard let scheme = baseURL.scheme?.lowercased(),
              let host = baseURL.host?.lowercased(),
              !host.isEmpty,
              baseURL.user == nil,
              baseURL.password == nil,
              baseURL.query == nil,
              baseURL.fragment == nil else {
            throw PocketPalError.invalidConfiguration
        }
        let loopbackHosts: Set<String> = ["localhost", "127.0.0.1", "::1", "[::1]"]
        guard scheme == "https" || (scheme == "http" && loopbackHosts.contains(host)) else {
            throw PocketPalError.insecureEndpoint
        }
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw PocketPalError.invalidConfiguration
        }
        while components.path.hasSuffix("/") {
            components.path.removeLast()
        }
        guard let normalized = components.url else { throw PocketPalError.invalidConfiguration }
        self.baseURL = normalized
    }

    fileprivate func endpoint(_ components: String...) -> URL {
        components.reduce(baseURL) { $0.appendingPathComponent($1) }
    }
}

public enum PocketPalError: Error, Equatable, LocalizedError {
    case invalidConfiguration
    case insecureEndpoint
    case invalidAPIKey
    case secureStorageUnavailable
    case invalidMessages
    case imageEndpointMustBeLocal
    case noModelLoaded
    case invalidResponse
    case noAssistantMessage
    case httpStatus(Int, message: String?)

    public var errorDescription: String? {
        switch self {
        case .invalidConfiguration:
            return "Enter the PocketPal server URL shown in PocketPal."
        case .insecureEndpoint:
            return "Use HTTPS, or HTTP only for a same-device loopback address such as localhost or 127.0.0.1."
        case .invalidAPIKey:
            return "PocketPal rejected or could not use the API key. Check the key in both apps."
        case .secureStorageUnavailable:
            return "iOS Keychain is unavailable. The PocketPal key was not stored insecurely."
        case .invalidMessages:
            return "The local chat request is invalid or too large."
        case .imageEndpointMustBeLocal:
            return "For photo privacy, image analysis requires PocketPal on this same iPhone (localhost/127.0.0.1). Remote endpoints are not allowed for image attachments."
        case .noModelLoaded:
            return "PocketPal is reachable, but no model is loaded. Load a model in PocketPal and try again."
        case .invalidResponse:
            return "PocketPal returned an invalid response."
        case .noAssistantMessage:
            return "PocketPal returned no assistant message."
        case .httpStatus(let status, let message):
            if status == 401 { return "PocketPal rejected the API key. Check the key in both apps." }
            if status == 403 { return "PocketPal refused the request. Check that its Local API server is enabled." }
            return message ?? "PocketPal request failed (HTTP \(status))."
        }
    }
}

public enum PocketPalMessageContent: Codable, Equatable, Sendable {
    case text(String)
    case parts([PocketPalContentPart])

    public var characterCount: Int {
        switch self {
        case .text(let value): return value.utf16.count
        case .parts(let values):
            return values.reduce(0) { total, part in
                total + (part.text?.utf16.count ?? 0) + (part.imageURL?.url.utf16.count ?? 0)
            }
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(String.self) {
            self = .text(value)
        } else {
            self = .parts(try container.decode([PocketPalContentPart].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .text(let value): try container.encode(value)
        case .parts(let values): try container.encode(values)
        }
    }
}

public struct PocketPalContentPart: Codable, Equatable, Sendable {
    public let type: String
    public let text: String?
    public let imageURL: ImageURL?

    enum CodingKeys: String, CodingKey {
        case type, text
        case imageURL = "image_url"
    }

    public struct ImageURL: Codable, Equatable, Sendable {
        public let url: String
        public init(dataURI: String) { self.url = dataURI }
    }

    public init(text: String) {
        self.type = "text"
        self.text = text
        self.imageURL = nil
    }

    public init(imageDataURI: String) {
        self.type = "image_url"
        self.text = nil
        self.imageURL = ImageURL(dataURI: imageDataURI)
    }
}

public struct PocketPalChatMessage: Codable, Equatable, Sendable {
    public let role: String
    public let content: PocketPalMessageContent

    public init(role: String, content: String) {
        self.role = role
        self.content = .text(content)
    }

    public init(role: String, parts: [PocketPalContentPart]) {
        self.role = role
        self.content = .parts(parts)
    }
}

/// Stores only the optional PocketPal API key. The URL itself is non-secret
/// configuration and is stored by the app in its preferences.
public struct KeychainPocketPalAPIKeyStore: Sendable {
    private let service: String
    private let account: String

    public init(service: String = "com.projectfreedom.ios.pocketpal", account: String = "api-key") {
        self.service = service
        self.account = account
    }

    public func save(_ key: String) throws {
        guard !key.isEmpty, key.utf8.count <= 512,
              key.unicodeScalars.allSatisfy({ $0.value >= 33 && $0.value <= 126 }) else {
            throw PocketPalError.invalidAPIKey
        }
        #if canImport(Security)
        let query = keychainQuery
        let data = Data(key.utf8)
        let update = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
        if update == errSecItemNotFound {
            var insert = query
            insert[kSecValueData as String] = data
            insert[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(insert as CFDictionary, nil) == errSecSuccess else {
                throw PocketPalError.secureStorageUnavailable
            }
        } else if update != errSecSuccess {
            throw PocketPalError.secureStorageUnavailable
        }
        #else
        throw PocketPalError.secureStorageUnavailable
        #endif
    }

    public func load() throws -> String? {
        #if canImport(Security)
        var query = keychainQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess,
              let data = result as? Data,
              let key = String(data: data, encoding: .utf8) else {
            throw PocketPalError.secureStorageUnavailable
        }
        return key
        #else
        throw PocketPalError.secureStorageUnavailable
        #endif
    }

    public func delete() throws {
        #if canImport(Security)
        let status = SecItemDelete(keychainQuery as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw PocketPalError.secureStorageUnavailable
        }
        #else
        throw PocketPalError.secureStorageUnavailable
        #endif
    }

    #if canImport(Security)
    private var keychainQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }
    #endif
}

private final class PocketPalRedirectBlocker: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public struct PocketPalClient: Sendable {
    private let configuration: PocketPalConfiguration
    private let session: URLSession

    public init(configuration: PocketPalConfiguration, session: URLSession? = nil) {
        self.configuration = configuration
        self.session = session ?? Self.makeSession()
    }

    private static func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 180
        configuration.timeoutIntervalForResource = 180
        return URLSession(
            configuration: configuration,
            delegate: PocketPalRedirectBlocker(),
            delegateQueue: nil
        )
    }

    public func makeModelsRequest(apiKey: String = "") throws -> URLRequest {
        var request = URLRequest(url: configuration.endpoint("v1", "models"), timeoutInterval: 180)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpShouldHandleCookies = false
        try addAuthorization(apiKey, to: &request)
        return request
    }

    public func makeCompletionRequest(
        messages: [PocketPalChatMessage],
        model: String,
        apiKey: String = ""
    ) throws -> URLRequest {
        guard !messages.isEmpty, messages.count <= 40,
              messages.allSatisfy({ ["system", "user", "assistant"].contains($0.role) &&
                  $0.content.characterCount > 0 && $0.content.characterCount <= 10_000_000 }),
              !model.isEmpty, model.utf8.count <= 256 else {
            throw PocketPalError.invalidMessages
        }
        var request = URLRequest(url: configuration.endpoint("v1", "chat", "completions"), timeoutInterval: 180)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpShouldHandleCookies = false
        try addAuthorization(apiKey, to: &request)
        request.httpBody = try JSONEncoder().encode(CompletionRequest(
            model: model,
            messages: messages,
            temperature: 0.7,
            maxTokens: 450,
            stream: false
        ))
        return request
    }

    public func discoverModel(apiKey: String = "") async throws -> String {
        let request = try makeModelsRequest(apiKey: apiKey)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let result = try JSONDecoder().decode(ModelsResponse.self, from: data)
        guard let model = result.data.first?.id, !model.isEmpty else {
            throw PocketPalError.noModelLoaded
        }
        return model
    }

    public func sendMessage(
        messages: [PocketPalChatMessage],
        apiKey: String = ""
    ) async throws -> AgentChatResponse {
        let model = try await discoverModel(apiKey: apiKey)
        let request = try makeCompletionRequest(messages: messages, model: model, apiKey: apiKey)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let result = try JSONDecoder().decode(CompletionResponse.self, from: data)
        guard let content = result.choices.first?.message.content, !content.isEmpty else {
            throw PocketPalError.noAssistantMessage
        }
        return AgentChatResponse(reply: content, model: result.model ?? model)
    }

    private func addAuthorization(_ apiKey: String, to request: inout URLRequest) throws {
        if apiKey.isEmpty { return }
        guard apiKey.utf8.count <= 512,
              apiKey.unicodeScalars.allSatisfy({ $0.value >= 33 && $0.value <= 126 }) else {
            throw PocketPalError.invalidAPIKey
        }
        request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
    }

    private static func validate(response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw PocketPalError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else {
            let payload = try? JSONDecoder().decode(ErrorResponse.self, from: data)
            throw PocketPalError.httpStatus(http.statusCode, message: payload?.message)
        }
    }

    private struct ModelsResponse: Decodable {
        let data: [Model]
        struct Model: Decodable { let id: String }
    }
    private struct CompletionRequest: Encodable {
        let model: String
        let messages: [PocketPalChatMessage]
        let temperature: Double
        let maxTokens: Int
        let stream: Bool
        enum CodingKeys: String, CodingKey {
            case model, messages, temperature, stream
            case maxTokens = "max_tokens"
        }
    }
    private struct CompletionResponse: Decodable {
        let model: String?
        let choices: [Choice]
        struct Choice: Decodable {
            let message: Message
            struct Message: Decodable { let content: String }
        }
    }
    private struct ErrorResponse: Decodable {
        let message: String?
        private enum CodingKeys: String, CodingKey { case error, message }
        private struct ErrorMessage: Decodable { let message: String? }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            if let text = try? values.decode(String.self, forKey: .error) {
                message = text
            } else if let object = try? values.decode(ErrorMessage.self, forKey: .error) {
                message = object.message
            } else {
                message = try values.decodeIfPresent(String.self, forKey: .message)
            }
        }
    }
}
