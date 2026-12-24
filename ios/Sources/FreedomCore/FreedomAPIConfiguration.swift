import Foundation

/// Configuration contains only the service origin. Never put provider API keys,
/// Memoh bearer tokens, or other long-lived credentials in the app bundle.
public struct FreedomAPIConfiguration: Equatable, Sendable {
    public let baseURL: URL

    public init(baseURL: URL) throws {
        guard let scheme = baseURL.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              baseURL.host != nil,
              baseURL.user == nil,
              baseURL.password == nil,
              baseURL.query == nil,
              baseURL.fragment == nil else {
            throw ConfigurationError.invalidBaseURL
        }

        #if !DEBUG
        guard scheme == "https" else {
            throw ConfigurationError.httpsRequired
        }
        #endif

        self.baseURL = baseURL
    }

    public enum ConfigurationError: Error, Equatable {
        case invalidBaseURL
        case httpsRequired
    }
}
