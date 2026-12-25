import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

#if canImport(Security)
import Security
#endif
#if canImport(CryptoKit)
import CryptoKit
#endif

public struct PairedDesktopDevice: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let endpoint: URL
    public let certificateSHA256: String
    public let credential: String
    public let scopes: [String]
    public let pairedAt: Date

    public init(
        id: String,
        name: String,
        endpoint: URL,
        certificateSHA256: String,
        credential: String,
        scopes: [String],
        pairedAt: Date = Date()
    ) throws {
        let fingerprint = certificateSHA256.lowercased().replacingOccurrences(of: "sha256:", with: "")
        guard Self.validIdentifier(id),
              !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              name.utf8.count <= 120,
              endpoint.scheme?.lowercased() == "https",
              endpoint.host != nil,
              endpoint.user == nil,
              endpoint.password == nil,
              endpoint.query == nil,
              endpoint.fragment == nil,
              Self.isSHA256Fingerprint(fingerprint),
              credential.utf8.count >= 32,
              credential.utf8.count <= 512,
              !scopes.isEmpty,
              scopes.count <= 32,
              scopes.allSatisfy({ Self.validScope($0) }) else {
            throw DevicePairingError.invalidDevice
        }
        self.id = id
        self.name = name
        self.endpoint = endpoint
        self.certificateSHA256 = fingerprint
        self.credential = credential
        self.scopes = Array(Set(scopes)).sorted()
        self.pairedAt = pairedAt
    }

    public static func isSHA256Fingerprint(_ value: String) -> Bool {
        value.count == 64 && value.unicodeScalars.allSatisfy {
            (48...57).contains($0.value) || (97...102).contains($0.value)
        }
    }

    private static func validIdentifier(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 128 &&
        value.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-").contains($0)
        }
    }

    private static func validScope(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 80 &&
        value.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-").contains($0)
        }
    }
}

public enum DevicePairingError: Error, Equatable {
    case invalidDevice
    case notFound
    case secureStorageUnavailable
    case storageFailure
    case certificatePinMismatch
    case pinnedTransportUnavailable
}

/// Stores per-device credentials. Implementations must never persist credentials in preferences or logs.
public protocol DeviceCredentialStore: Sendable {
    func save(_ device: PairedDesktopDevice) async throws
    func load(id: String) async throws -> PairedDesktopDevice
    func list() async throws -> [PairedDesktopDevice]
    func delete(id: String) async throws
}

public actor KeychainDeviceCredentialStore: DeviceCredentialStore {
    private let service: String

    public init(service: String = "com.projectfreedom.desktop-pairings") {
        self.service = service
    }

    public func save(_ device: PairedDesktopDevice) async throws {
        #if canImport(Security)
        let data = try JSONEncoder().encode(device)
        let key = baseQuery(id: device.id)
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(key as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var insert = key
            update.forEach { insert[$0.key] = $0.value }
            let addStatus = SecItemAdd(insert as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw DevicePairingError.storageFailure }
        } else if status != errSecSuccess {
            throw DevicePairingError.storageFailure
        }
        #else
        throw DevicePairingError.secureStorageUnavailable
        #endif
    }

    public func load(id: String) async throws -> PairedDesktopDevice {
        #if canImport(Security)
        var query = baseQuery(id: id)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status != errSecItemNotFound else { throw DevicePairingError.notFound }
        guard status == errSecSuccess, let data = result as? Data,
              let device = try? JSONDecoder().decode(PairedDesktopDevice.self, from: data) else {
            throw DevicePairingError.storageFailure
        }
        return device
        #else
        throw DevicePairingError.secureStorageUnavailable
        #endif
    }

    public func list() async throws -> [PairedDesktopDevice] {
        #if canImport(Security)
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]
        query[kSecAttrSynchronizable as String] = false
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let records = result as? [Data] else {
            throw DevicePairingError.storageFailure
        }
        return try records.map { try JSONDecoder().decode(PairedDesktopDevice.self, from: $0) }
            .sorted { $0.pairedAt > $1.pairedAt }
        #else
        throw DevicePairingError.secureStorageUnavailable
        #endif
    }

    public func delete(id: String) async throws {
        #if canImport(Security)
        let status = SecItemDelete(baseQuery(id: id) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw DevicePairingError.storageFailure
        }
        #else
        throw DevicePairingError.secureStorageUnavailable
        #endif
    }

    #if canImport(Security)
    private func baseQuery(id: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: id,
            kSecAttrSynchronizable as String: false
        ]
    }
    #endif
}

/// Creates an ephemeral URLSession that accepts only a normally trusted HTTPS
/// server whose leaf-certificate SHA-256 matches a fingerprint obtained out of band.
public final class PinnedDesktopTransport: @unchecked Sendable {
    public let session: URLSession

    public init(certificateSHA256: String) throws {
        let normalized = certificateSHA256.lowercased().replacingOccurrences(of: "sha256:", with: "")
        guard PairedDesktopDevice.isSHA256Fingerprint(normalized) else {
            throw DevicePairingError.invalidDevice
        }
        #if canImport(Security) && canImport(CryptoKit)
        let delegate = DesktopCertificatePinDelegate(expectedFingerprint: normalized)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        self.session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        #else
        throw DevicePairingError.pinnedTransportUnavailable
        #endif
    }
}

#if canImport(Security) && canImport(CryptoKit)
private final class DesktopCertificatePinDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
    private let expectedFingerprint: String

    init(expectedFingerprint: String) { self.expectedFingerprint = expectedFingerprint }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let certificate = SecTrustGetCertificateAtIndex(trust, 0) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let certificateData = SecCertificateCopyData(certificate) as Data
        let actual = SHA256.hash(data: certificateData).map { String(format: "%02x", $0) }.joined()
        guard actual == expectedFingerprint,
              SecTrustSetAnchorCertificates(trust, [certificate] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}
#endif
