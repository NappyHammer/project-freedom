import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Security)
import Security
#endif

/// Firebase's refresh token is the long-lived credential. Keep it in Keychain;
/// short-lived ID tokens are returned to the caller and are never persisted here.
public protocol FirebaseRefreshTokenStore: Sendable {
    func save(_ token: String) throws
    func load() throws -> String?
    func delete() throws
}

public struct KeychainFirebaseRefreshTokenStore: FirebaseRefreshTokenStore, Sendable {
    private let service: String
    private let account: String

    public init(service: String = "com.projectfreedom.ios.firebase", account: String = "refresh-token") {
        self.service = service
        self.account = account
    }

    public func save(_ token: String) throws {
        guard !token.isEmpty else { throw FirebaseAuthenticationError.invalidTokenResponse }
        #if canImport(Security)
        let key = query
        let data = Data(token.utf8)
        let update = SecItemUpdate(key as CFDictionary, [kSecValueData: data] as CFDictionary)
        if update == errSecItemNotFound {
            var insert = key
            insert[kSecValueData as String] = data
            insert[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            let status = SecItemAdd(insert as CFDictionary, nil)
            guard status == errSecSuccess else { throw FirebaseAuthenticationError.secureStorageUnavailable }
        } else if update != errSecSuccess {
            throw FirebaseAuthenticationError.secureStorageUnavailable
        }
        #else
        throw FirebaseAuthenticationError.secureStorageUnavailable
        #endif
    }

    public func load() throws -> String? {
        #if canImport(Security)
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data,
              let token = String(data: data, encoding: .utf8) else {
            throw FirebaseAuthenticationError.secureStorageUnavailable
        }
        return token
        #else
        throw FirebaseAuthenticationError.secureStorageUnavailable
        #endif
    }

    public func delete() throws {
        #if canImport(Security)
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw FirebaseAuthenticationError.secureStorageUnavailable
        }
        #else
        throw FirebaseAuthenticationError.secureStorageUnavailable
        #endif
    }

    #if canImport(Security)
    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }
    #endif
}

public struct FirebaseAuthConfiguration: Equatable, Sendable {
    public let apiKey: String

    public init(apiKey: String) throws {
        let value = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, !value.contains("\n") else {
            throw FirebaseAuthenticationError.invalidConfiguration
        }
        self.apiKey = value
    }
}

public struct FirebaseAuthSession: Equatable, Sendable {
    public let userID: String
    public let email: String
    public let idToken: String
    public let expiresAt: Date
}

/// Firebase Authentication REST flow. Firebase refresh tokens are stored using
/// the injected secure store; ID tokens are short-lived and only returned in memory.
public struct FirebaseAuthenticationClient: Sendable {
    private let configuration: FirebaseAuthConfiguration
    private let tokenStore: any FirebaseRefreshTokenStore
    private let session: URLSession

    public init(
        configuration: FirebaseAuthConfiguration,
        tokenStore: any FirebaseRefreshTokenStore = KeychainFirebaseRefreshTokenStore(),
        session: URLSession = .shared
    ) {
        self.configuration = configuration
        self.tokenStore = tokenStore
        self.session = session
    }

    public func signIn(email: String, password: String) async throws -> FirebaseAuthSession {
        let cleanEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanEmail.isEmpty, !password.isEmpty else {
            throw FirebaseAuthenticationError.invalidCredentials
        }
        let signIn: SignInResponse = try await post(
            path: "accounts:signInWithPassword",
            body: SignInRequest(email: cleanEmail, password: password, returnSecureToken: true),
            as: SignInResponse.self
        )
        let account: LookupResponse = try await post(
            path: "accounts:lookup",
            body: LookupRequest(idToken: signIn.idToken),
            as: LookupResponse.self
        )
        guard account.users.first?.emailVerified == true else {
            throw FirebaseAuthenticationError.emailNotVerified
        }
        try tokenStore.save(signIn.refreshToken)
        return FirebaseAuthSession(
            userID: signIn.localID,
            email: signIn.email,
            idToken: signIn.idToken,
            expiresAt: Date().addingTimeInterval(TimeInterval(signIn.expiresIn) ?? 3600)
        )
    }

    /// Exchanges an Apple identity token for a Firebase ID/refresh-token pair.
    /// Pass the original nonce; the Apple request must contain its SHA-256 hash.
    public func signInWithApple(identityToken: String, rawNonce: String) async throws -> FirebaseAuthSession {
        guard !identityToken.isEmpty, !rawNonce.isEmpty,
              !identityToken.contains("\\n"), !rawNonce.contains("\\n") else {
            throw FirebaseAuthenticationError.invalidCredentials
        }
        var components = URLComponents(string: "https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp")!
        components.queryItems = [URLQueryItem(name: "key", value: configuration.apiKey)]
        var request = URLRequest(url: components.url!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let postBody = [
            "id_token=" + Self.formEncode(identityToken),
            "providerId=apple.com",
            "nonce=" + Self.formEncode(rawNonce)
        ].joined(separator: "&")
        request.httpBody = try JSONEncoder().encode(AppleSignInRequest(
            postBody: postBody,
            requestUri: "https://localhost",
            returnSecureToken: true,
            returnIdpCredential: true
        ))
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let result = try JSONDecoder().decode(AppleSignInResponse.self, from: data)
        guard !result.idToken.isEmpty, !result.refreshToken.isEmpty, !result.localID.isEmpty else {
            throw FirebaseAuthenticationError.invalidTokenResponse
        }
        try tokenStore.save(result.refreshToken)
        return FirebaseAuthSession(
            userID: result.localID,
            email: result.email ?? "",
            idToken: result.idToken,
            expiresAt: Date().addingTimeInterval(TimeInterval(result.expiresIn) ?? 3600)
        )
    }

    private static func formEncode(_ value: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&+=")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    /// Exchanges the stored Firebase refresh token for a fresh ID token.
    public func refreshIDToken() async throws -> FirebaseAuthSession {
        guard let refreshToken = try tokenStore.load(), !refreshToken.isEmpty else {
            throw FirebaseAuthenticationError.noStoredSession
        }
        var components = URLComponents(string: "https://securetoken.googleapis.com/v1/token")!
        components.queryItems = [URLQueryItem(name: "key", value: configuration.apiKey)]
        var request = URLRequest(url: components.url!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var form = URLComponents()
        form.queryItems = [
            URLQueryItem(name: "grant_type", value: "refresh_token"),
            URLQueryItem(name: "refresh_token", value: refreshToken)
        ]
        request.httpBody = form.percentEncodedQuery?.data(using: .utf8)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        let refreshed = try JSONDecoder().decode(RefreshResponse.self, from: data)
        try tokenStore.save(refreshed.refreshToken)
        return FirebaseAuthSession(
            userID: refreshed.userID,
            email: refreshed.email ?? "",
            idToken: refreshed.idToken,
            expiresAt: Date().addingTimeInterval(TimeInterval(refreshed.expiresIn) ?? 3600)
        )
    }

    public func signOut() throws {
        try tokenStore.delete()
    }

    private func post<Response: Decodable, Body: Encodable>(
        path: String,
        body: Body,
        as: Response.Type
    ) async throws -> Response {
        var components = URLComponents(string: "https://identitytoolkit.googleapis.com/v1/\(path)")!
        components.queryItems = [URLQueryItem(name: "key", value: configuration.apiKey)]
        var request = URLRequest(url: components.url!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await session.data(for: request)
        try Self.validate(response: response, data: data)
        return try JSONDecoder().decode(Response.self, from: data)
    }

    private static func validate(response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else {
            throw FirebaseAuthenticationError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            let payload = try? JSONDecoder().decode(FirebaseErrorResponse.self, from: data)
            throw FirebaseAuthenticationError.httpStatus(http.statusCode, message: payload?.error.message)
        }
    }

    private struct AppleSignInRequest: Encodable {
        let postBody: String
        let requestUri: String
        let returnSecureToken: Bool
        let returnIdpCredential: Bool
    }
    private struct AppleSignInResponse: Decodable {
        let idToken: String
        let refreshToken: String
        let expiresIn: String
        let localID: String
        let email: String?
        enum CodingKeys: String, CodingKey {
            case idToken, refreshToken, expiresIn, email
            case localID = "localId"
        }
    }
    private struct SignInRequest: Encodable {
        let email: String
        let password: String
        let returnSecureToken: Bool
    }
    private struct SignInResponse: Decodable {
        let idToken: String
        let refreshToken: String
        let expiresIn: String
        let localID: String
        let email: String
        enum CodingKeys: String, CodingKey {
            case idToken, refreshToken, expiresIn, email
            case localID = "localId"
        }
    }
    private struct LookupRequest: Encodable { let idToken: String }
    private struct LookupResponse: Decodable {
        let users: [User]
        struct User: Decodable { let emailVerified: Bool }
    }
    private struct RefreshResponse: Decodable {
        let idToken: String
        let refreshToken: String
        let expiresIn: String
        let userID: String
        let email: String?
        enum CodingKeys: String, CodingKey {
            case idToken = "id_token"
            case refreshToken = "refresh_token"
            case expiresIn = "expires_in"
            case email
            case userID = "user_id"
        }
    }
    private struct FirebaseErrorResponse: Decodable {
        let error: FirebaseError
        struct FirebaseError: Decodable { let message: String }
    }
}

public enum FirebaseAuthenticationError: Error, Equatable {
    case invalidConfiguration
    case invalidCredentials
    case invalidResponse
    case invalidTokenResponse
    case emailNotVerified
    case noStoredSession
    case secureStorageUnavailable
    case httpStatus(Int, message: String?)
}
