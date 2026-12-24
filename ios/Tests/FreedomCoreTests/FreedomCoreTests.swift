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

    func testLocalConversationStorePersistsAndClearsHistory() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let fileURL = directory.appendingPathComponent("history.json")
        let store = LocalConversationStore(fileURL: fileURL)
        let messages = [
            ChatMessage(role: .user, text: "Keep this on device"),
            ChatMessage(role: .assistant, text: "I will.")
        ]

        try await store.save(messages)
        let savedMessages = try await store.load()
        XCTAssertEqual(savedMessages, messages)

        try await store.clear()
        let clearedMessages = try await store.load()
        XCTAssertEqual(clearedMessages, [])
        try? FileManager.default.removeItem(at: directory)
    }

    func testLocalConversationStoreBoundsStoredHistory() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let fileURL = directory.appendingPathComponent("history.json")
        let store = LocalConversationStore(fileURL: fileURL)
        let messages = (0..<205).map { index in
            ChatMessage(role: index.isMultiple(of: 2) ? .user : .assistant, text: "Message \\(index)")
        }

        try await store.save(messages)
        let restored = try await store.load()
        XCTAssertEqual(restored.count, 200)
        XCTAssertEqual(restored.first?.text, "Message 5")
        XCTAssertEqual(restored.last?.text, "Message 204")
        try? FileManager.default.removeItem(at: directory)
    }

    func testLocalConversationStoreRejectsOversizedMessage() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let store = LocalConversationStore(fileURL: directory.appendingPathComponent("history.json"))
        let oversized = ChatMessage(role: .user, text: String(repeating: "x", count: 12_001))
        do {
            try await store.save([oversized])
            XCTFail("Expected oversized message to be rejected")
        } catch LocalConversationStoreError.invalidMessage {
            // Expected: local history enforces the same bounded message size as the API.
        }
        try? FileManager.default.removeItem(at: directory)
    }

}
