import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Security)
import Security
#endif

private struct DesktopIdentityResponse: Decodable {
    let transport: String
    let certificateFingerprint: String
}
private struct PairingRequestBody: Encodable {
    let sessionId: String
    let code: String
    let deviceName: String
    let deliverySecret: String
}
private struct PairingRequestResponse: Decodable {
    let requestId: String
    let deviceName: String
    let status: String
}
private struct PairingClaimBody: Encodable {
    let requestId: String
    let deliverySecret: String
}
private struct PairingClaimResponse: Decodable {
    struct Device: Decodable {
        let id: String
        let name: String
        let scopes: [String]
    }
    let status: String
    let device: Device?
    let token: String?
}

public enum DesktopPairingClientError: Error, Equatable {
    case invalidEndpoint
    case invalidServerResponse
    case rejected
    case timedOut
}

/// The initial identity lookup is read-only and sends no secrets. The user must
/// compare its fingerprint against the value displayed locally by the desktop.
public struct DesktopPairingClient: Sendable {
    private let credentialStore: any DeviceCredentialStore
    private let identitySession: URLSession

    public init(credentialStore: any DeviceCredentialStore = KeychainDeviceCredentialStore()) {
        self.credentialStore = credentialStore
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        #if canImport(Security)
        self.identitySession = URLSession(
            configuration: configuration,
            delegate: UnverifiedDesktopIdentityDelegate(),
            delegateQueue: nil
        )
        #else
        self.identitySession = URLSession(configuration: configuration)
        #endif
    }

    public func inspectIdentity(endpoint: URL) async throws -> String {
        let base = try validatedEndpoint(endpoint)
        var request = URLRequest(url: base.appendingPathComponent("v1/security/identity"))
        request.httpMethod = "GET"
        request.timeoutInterval = 10
        let (data, response) = try await identitySession.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw DesktopPairingClientError.invalidServerResponse
        }
        let identity = try JSONDecoder().decode(DesktopIdentityResponse.self, from: data)
        let fingerprint = identity.certificateFingerprint.lowercased().replacingOccurrences(of: "sha256:", with: "")
        guard identity.transport == "https", PairedDesktopDevice.isSHA256Fingerprint(fingerprint) else {
            throw DesktopPairingClientError.invalidServerResponse
        }
        return fingerprint
    }

    public func pair(
        endpoint: URL,
        confirmedFingerprint: String,
        sessionID: String,
        code: String,
        deviceName: String,
        timeoutSeconds: Int = 120
    ) async throws -> PairedDesktopDevice {
        let base = try validatedEndpoint(endpoint)
        let fingerprint = confirmedFingerprint.lowercased().replacingOccurrences(of: "sha256:", with: "")
        guard PairedDesktopDevice.isSHA256Fingerprint(fingerprint),
              !sessionID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              sessionID.utf8.count <= 64,
              !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              code.utf8.count <= 64,
              !deviceName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              deviceName.utf8.count <= 120,
              (15...180).contains(timeoutSeconds) else {
            throw DesktopPairingClientError.invalidEndpoint
        }

        let transport = try PinnedDesktopTransport(certificateSHA256: fingerprint)
        let secret = Self.randomBase64URL()
        var submit = URLRequest(url: base.appendingPathComponent("v1/pairing/request"))
        submit.httpMethod = "POST"
        submit.timeoutInterval = 15
        submit.setValue("application/json", forHTTPHeaderField: "Content-Type")
        submit.httpBody = try JSONEncoder().encode(PairingRequestBody(
            sessionId: sessionID, code: code, deviceName: deviceName, deliverySecret: secret
        ))
        let (requestData, requestResponse) = try await transport.session.data(for: submit)
        guard let requestHTTP = requestResponse as? HTTPURLResponse, requestHTTP.statusCode == 202 else {
            throw DesktopPairingClientError.invalidServerResponse
        }
        let pairingRequest = try JSONDecoder().decode(PairingRequestResponse.self, from: requestData)
        guard pairingRequest.status == "pending", !pairingRequest.requestId.isEmpty else {
            throw DesktopPairingClientError.invalidServerResponse
        }

        let deadline = Date().addingTimeInterval(TimeInterval(timeoutSeconds))
        while Date() < deadline {
            try Task.checkCancellation()
            var claim = URLRequest(url: base.appendingPathComponent("v1/pairing/claim"))
            claim.httpMethod = "POST"
            claim.timeoutInterval = 15
            claim.setValue("application/json", forHTTPHeaderField: "Content-Type")
            claim.httpBody = try JSONEncoder().encode(PairingClaimBody(
                requestId: pairingRequest.requestId, deliverySecret: secret
            ))
            let (claimData, claimResponse) = try await transport.session.data(for: claim)
            guard let claimHTTP = claimResponse as? HTTPURLResponse, claimHTTP.statusCode == 200 else {
                throw DesktopPairingClientError.invalidServerResponse
            }
            let result = try JSONDecoder().decode(PairingClaimResponse.self, from: claimData)
            if result.status == "rejected" { throw DesktopPairingClientError.rejected }
            if result.status == "approved" {
                guard let device = result.device, let token = result.token else {
                    throw DesktopPairingClientError.invalidServerResponse
                }
                let paired = try PairedDesktopDevice(
                    id: device.id, name: device.name, endpoint: base,
                    certificateSHA256: fingerprint, credential: token, scopes: device.scopes
                )
                try await credentialStore.save(paired)
                return paired
            }
            guard result.status == "pending" else {
                throw DesktopPairingClientError.invalidServerResponse
            }
            try await Task.sleep(for: .seconds(2))
        }
        throw DesktopPairingClientError.timedOut
    }

    private func validatedEndpoint(_ endpoint: URL) throws -> URL {
        guard endpoint.scheme?.lowercased() == "https", endpoint.host != nil,
              endpoint.user == nil, endpoint.password == nil,
              endpoint.path.isEmpty || endpoint.path == "/",
              endpoint.query == nil, endpoint.fragment == nil else {
            throw DesktopPairingClientError.invalidEndpoint
        }
        return endpoint
    }

    private static func randomBase64URL() -> String {
        let bytes = Data((0..<32).map { _ in UInt8.random(in: .min ... .max) })
        return bytes.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

#if canImport(Security)
private final class UnverifiedDesktopIdentityDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        // Only the public fingerprint endpoint uses this session; no secret is sent here.
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

#endif
