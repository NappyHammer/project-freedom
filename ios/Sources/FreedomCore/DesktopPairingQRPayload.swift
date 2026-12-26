import Foundation

public enum DesktopPairingQRPayloadError: Error, Equatable {
    case invalidURL
    case nonLocalAddress
    case invalidPairingData
}

/// Parses the local desktop QR format. Only private IPv4 addresses are accepted,
/// preventing a scanned QR from redirecting the app to an arbitrary public host.
public struct DesktopPairingQRPayload: Equatable, Sendable {
    public let endpoint: URL
    public let sessionID: String
    public let code: String
    public let certificateSHA256: String

    public init(url: URL) throws {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "https",
              components.user == nil, components.password == nil,
              components.query == nil,
              components.path == "/connect",
              let host = components.host,
              let port = components.port, (1024...65535).contains(port) else {
            throw DesktopPairingQRPayloadError.invalidURL
        }
        guard Self.isPrivateIPv4(host) else {
            throw DesktopPairingQRPayloadError.nonLocalAddress
        }
        guard let fragment = components.fragment, fragment.hasPrefix("pair=") else {
            throw DesktopPairingQRPayloadError.invalidPairingData
        }
        let parts = fragment.dropFirst(5).split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3,
              Self.validToken(String(parts[0])),
              Self.validToken(String(parts[1])),
              PairedDesktopDevice.isSHA256Fingerprint(String(parts[2]).lowercased()) else {
            throw DesktopPairingQRPayloadError.invalidPairingData
        }
        var endpointComponents = URLComponents()
        endpointComponents.scheme = "https"
        endpointComponents.host = host
        endpointComponents.port = port
        guard let endpoint = endpointComponents.url else {
            throw DesktopPairingQRPayloadError.invalidURL
        }
        self.endpoint = endpoint
        self.sessionID = String(parts[0])
        self.code = String(parts[1])
        self.certificateSHA256 = String(parts[2]).lowercased()
    }

    private static func validToken(_ value: String) -> Bool {
        (20...64).contains(value.utf8.count) &&
        value.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-").contains($0)
        }
    }

    private static func isPrivateIPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".")
        guard parts.count == 4 else { return false }
        let octets = parts.compactMap { UInt8($0) }
        guard octets.count == 4 else { return false }
        let a = octets[0], b = octets[1]
        return a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168)
    }
}
