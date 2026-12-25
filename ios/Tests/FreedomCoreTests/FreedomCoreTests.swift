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

    func testFirebaseAuthenticationOnlyInvalidatesTerminalRefreshTokenErrors() {
        XCTAssertTrue(FirebaseAuthenticationError.httpStatus(400, message: "TOKEN_EXPIRED").invalidatesStoredSession)
        XCTAssertTrue(FirebaseAuthenticationError.httpStatus(400, message: "INVALID_REFRESH_TOKEN").invalidatesStoredSession)
        XCTAssertTrue(FirebaseAuthenticationError.httpStatus(400, message: "USER_DISABLED").invalidatesStoredSession)
    }

    func testFirebaseAuthenticationPreservesSessionForTransientAndNonTerminalErrors() {
        XCTAssertFalse(FirebaseAuthenticationError.httpStatus(503, message: "SERVICE_UNAVAILABLE").invalidatesStoredSession)
        XCTAssertFalse(FirebaseAuthenticationError.httpStatus(400, message: "INVALID_ID_TOKEN").invalidatesStoredSession)
        XCTAssertFalse(FirebaseAuthenticationError.invalidResponse.invalidatesStoredSession)
        XCTAssertFalse(FirebaseAuthenticationError.secureStorageUnavailable.invalidatesStoredSession)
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

    func testLocalConversationStoreRestoresHistoryFromNewInstance() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let fileURL = directory.appendingPathComponent("conversations.json")
        let firstStore = LocalConversationStore(fileURL: fileURL)
        let conversation = try await firstStore.createConversation()
        let messages = [
            ChatMessage(role: .user, text: "Survive an app relaunch"),
            ChatMessage(role: .assistant, text: "The saved thread is still here.")
        ]
        try await firstStore.save(messages, for: conversation.id)

        // A new store instance reads only the persisted file, like a fresh app process.
        let relaunchedStore = LocalConversationStore(fileURL: fileURL)
        let restored = try await relaunchedStore.loadConversations()
        XCTAssertEqual(restored.count, 1)
        XCTAssertEqual(restored.first?.id, conversation.id)
        XCTAssertEqual(restored.first?.messages, messages)

        try await relaunchedStore.clear()
        try? FileManager.default.removeItem(at: directory)
    }

    func testLocalConversationStoreBoundsStoredHistory() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let fileURL = directory.appendingPathComponent("history.json")
        let store = LocalConversationStore(fileURL: fileURL)
        let messages = (0..<205).map { index in
            ChatMessage(role: index.isMultiple(of: 2) ? .user : .assistant, text: "Message \(index)")
        }

        try await store.save(messages)
        let restored = try await store.load()
        XCTAssertEqual(restored.count, 200)
        XCTAssertEqual(restored.first?.text, "Message 5")
        XCTAssertEqual(restored.last?.text, "Message 204")
        try? FileManager.default.removeItem(at: directory)
    }

    func testLocalConversationStoreDoesNotOverwriteCorruptHistory() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let fileURL = directory.appendingPathComponent("conversations.json")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let corruptData = Data("{not valid conversation JSON".utf8)
        try corruptData.write(to: fileURL)

        let store = LocalConversationStore(fileURL: fileURL)
        do {
            _ = try await store.createConversation()
            XCTFail("Expected corrupt history to fail closed")
        } catch {
            // A corrupt history must not be silently replaced with a new empty store.
        }
        XCTAssertEqual(try Data(contentsOf: fileURL), corruptData)

        try await store.clear()
        let recovered = try await store.createConversation()
        let restored = try await store.loadConversations()
        XCTAssertEqual(restored, [recovered])
        try await store.clear()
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

    func testLocalConversationStoreKeepsMultipleThreadsSeparateAndTitlesThem() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let store = LocalConversationStore(fileURL: directory.appendingPathComponent("conversations.json"))
        let first = try await store.createConversation()
        let second = try await store.createConversation()

        let firstMessages = [
            ChatMessage(role: .user, text: "Plan a weekend trip"),
            ChatMessage(role: .assistant, text: "Let's plan it.")
        ]
        let secondMessages = [
            ChatMessage(role: .user, text: "Explain photosynthesis"),
            ChatMessage(role: .assistant, text: "Plants convert light into energy.")
        ]
        try await store.save(firstMessages, for: first.id)
        try await store.save(secondMessages, for: second.id)

        let conversations = try await store.loadConversations()
        XCTAssertEqual(conversations.count, 2)
        XCTAssertEqual(conversations.first(where: { $0.id == first.id })?.messages, firstMessages)
        XCTAssertEqual(conversations.first(where: { $0.id == second.id })?.messages, secondMessages)
        XCTAssertEqual(conversations.first(where: { $0.id == first.id })?.title, "Plan a weekend trip")
        XCTAssertEqual(conversations.first(where: { $0.id == second.id })?.title, "Explain photosynthesis")
        try await store.clear()
        try? FileManager.default.removeItem(at: directory)
    }

    func testLocalConversationStoreMigratesLegacySingleThreadHistory() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let fileURL = directory.appendingPathComponent("conversations.json")
        let legacyURL = directory.appendingPathComponent("local-conversation.json")
        let legacyMessages = [
            ChatMessage(role: .user, text: "My old conversation"),
            ChatMessage(role: .assistant, text: "It is preserved.")
        ]
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(legacyMessages).write(to: legacyURL)

        let store = LocalConversationStore(fileURL: fileURL, legacyFileURL: legacyURL)
        let migrated = try await store.loadConversations()
        XCTAssertEqual(migrated.count, 1)
        XCTAssertEqual(migrated[0].title, "My old conversation")
        XCTAssertEqual(migrated[0].messages, legacyMessages)
        XCTAssertTrue(FileManager.default.fileExists(atPath: fileURL.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: legacyURL.path))
        try await store.clear()
        try? FileManager.default.removeItem(at: directory)
    }

    func testLocalConversationStoreEnforcesConversationLimit() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let store = LocalConversationStore(fileURL: directory.appendingPathComponent("conversations.json"))
        for _ in 0..<LocalConversationStore.maximumConversations {
            _ = try await store.createConversation()
        }
        do {
            _ = try await store.createConversation()
            XCTFail("Expected the local conversation limit to be enforced")
        } catch LocalConversationStoreError.conversationLimitReached {
            // Expected: local history has a fixed storage bound.
        }
        try await store.clear()
        try? FileManager.default.removeItem(at: directory)
    }

}
