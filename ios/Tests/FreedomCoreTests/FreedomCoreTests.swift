import XCTest
@testable import FreedomCore

final class FreedomCoreTests: XCTestCase {
    func testAcceptsHTTPSServiceOrigin() throws {
        let url = try XCTUnwrap(URL(string: "https://freedom.example"))
        let configuration = try FreedomAPIConfiguration(baseURL: url)
        XCTAssertEqual(configuration.baseURL, url)
    }

    func testRejectsURLWithEmbeddedCredentials() throws {
        let url = try XCTUnwrap(URL(string: "https://user:secret@freedom.example"))
        XCTAssertThrowsError(try FreedomAPIConfiguration(baseURL: url))
    }

    func testRejectsURLWithQueryOrFragment() throws {
        let url = try XCTUnwrap(URL(string: "https://freedom.example/?token=secret"))
        XCTAssertThrowsError(try FreedomAPIConfiguration(baseURL: url))
    }

    func testChatMessageRetainsItsContentAndRole() {
        let message = ChatMessage(role: .user, text: "Hello, Freedom")
        XCTAssertEqual(message.role, .user)
        XCTAssertEqual(message.text, "Hello, Freedom")
    }
    func testFirebaseAuthConfigurationRejectsBlankAPIKey() {
        XCTAssertThrowsError(try FirebaseAuthConfiguration(apiKey: "  "))
    }

    func testFirebaseAuthConfigurationTrimsAPIKey() throws {
        let configuration = try FirebaseAuthConfiguration(apiKey: "  public-firebase-web-api-key  ")
        XCTAssertEqual(configuration.apiKey, "public-firebase-web-api-key")
    }

    func testFirebaseAuthConfigurationRejectsUnexpandedBuildSetting() {
        XCTAssertThrowsError(try FirebaseAuthConfiguration(apiKey: "$(FIREBASE_API_KEY)"))
    }

    func testLocalOnlyModeAllowsLocalProviderButNotCloudFeatures() {
        XCTAssertTrue(FreedomAccessMode.localOnly.canUseLocalProvider)
        XCTAssertFalse(FreedomAccessMode.localOnly.canUseCloudFeatures)
    }

    func testAuthenticatedModeAllowsCloudAndLocalProviders() {
        XCTAssertTrue(FreedomAccessMode.authenticated.canUseCloudFeatures)
        XCTAssertTrue(FreedomAccessMode.authenticated.canUseLocalProvider)
    }

}
