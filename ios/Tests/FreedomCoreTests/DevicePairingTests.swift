import XCTest
@testable import FreedomCore

final class DevicePairingTests: XCTestCase {
    private let fingerprint = String(repeating: "a1", count: 32)

    func testPairedDeviceRequiresHTTPSAndValidCertificateFingerprint() throws {
        let endpoint = try XCTUnwrap(URL(string: "https://192.168.1.20:8443"))
        let device = try PairedDesktopDevice(
            id: "desktop-1",
            name: "My workstation",
            endpoint: endpoint,
            certificateSHA256: fingerprint,
            credential: String(repeating: "x", count: 48),
            scopes: ["chat.use", "models.list"]
        )
        XCTAssertEqual(device.certificateSHA256, fingerprint)
        XCTAssertEqual(device.scopes, ["chat.use", "models.list"])
    }

    func testPairedDeviceRejectsPlainHTTPAndMalformedFingerprint() throws {
        let http = try XCTUnwrap(URL(string: "http://192.168.1.20:8443"))
        XCTAssertThrowsError(try PairedDesktopDevice(
            id: "desktop-1", name: "Workstation", endpoint: http,
            certificateSHA256: fingerprint, credential: String(repeating: "x", count: 48),
            scopes: ["chat.use"]
        ))
        let https = try XCTUnwrap(URL(string: "https://192.168.1.20:8443"))
        XCTAssertThrowsError(try PairedDesktopDevice(
            id: "desktop-1", name: "Workstation", endpoint: https,
            certificateSHA256: "not-a-fingerprint", credential: String(repeating: "x", count: 48),
            scopes: ["chat.use"]
        ))
    }

    func testPairedDeviceRejectsWeakCredentialsAndInvalidScopes() throws {
        let endpoint = try XCTUnwrap(URL(string: "https://freedom.local:8443"))
        XCTAssertThrowsError(try PairedDesktopDevice(
            id: "desktop-1", name: "Workstation", endpoint: endpoint,
            certificateSHA256: fingerprint, credential: "short", scopes: ["chat.use"]
        ))
        XCTAssertThrowsError(try PairedDesktopDevice(
            id: "desktop-1", name: "Workstation", endpoint: endpoint,
            certificateSHA256: fingerprint, credential: String(repeating: "x", count: 48),
            scopes: ["../admin"]
        ))
    }

    func testKeychainStoreDoesNotPretendToWorkOnNonApplePlatforms() async {
        #if !canImport(Security)
        let store = KeychainDeviceCredentialStore()
        do {
            _ = try await store.list()
            XCTFail("Expected secure storage to be unavailable.")
        } catch {
            XCTAssertEqual(error as? DevicePairingError, .secureStorageUnavailable)
        }
        #endif
    }
}

    func testPinnedTransportRejectsMalformedFingerprintBeforeNetworking() {
        XCTAssertThrowsError(try PinnedDesktopTransport(certificateSHA256: "not-valid"))
    }

    func testPinnedTransportIsExplicitlyUnavailableOutsideAppleSecurityPlatforms() {
        #if !canImport(Security) || !canImport(CryptoKit)
        XCTAssertThrowsError(try PinnedDesktopTransport(certificateSHA256: fingerprint)) { error in
            XCTAssertEqual(error as? DevicePairingError, .pinnedTransportUnavailable)
        }
        #endif
        func testPinnedTransportRejectsMalformedFingerprintBeforeNetworking() {
        XCTAssertThrowsError(try PinnedDesktopTransport(certificateSHA256: "not-valid"))
    }

    func testPinnedTransportIsExplicitlyUnavailableOutsideAppleSecurityPlatforms() {
        #if !canImport(Security) || !canImport(CryptoKit)
        XCTAssertThrowsError(try PinnedDesktopTransport(certificateSHA256: fingerprint)) { error in
            XCTAssertEqual(error as? DevicePairingError, .pinnedTransportUnavailable)
        }
        #endif
    }
}
