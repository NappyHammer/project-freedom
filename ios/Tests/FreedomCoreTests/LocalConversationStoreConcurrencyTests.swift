import XCTest
@testable import FreedomCore

private actor PausingMemoryAdapter: MemoryStorageAdapter {
    private var values: [String: String] = [:]
    private var shouldPauseFirstRead = true
    private var readStarted: CheckedContinuation<Void, Never>?
    private var releaseReadContinuation: CheckedContinuation<Void, Never>?

    func getItem(_ key: String) async throws -> String? {
        if shouldPauseFirstRead {
            shouldPauseFirstRead = false
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                releaseReadContinuation = continuation
                readStarted?.resume()
                readStarted = nil
            }
        }
        return values[key]
    }

    func setItem(_ key: String, value: String) async throws {
        values[key] = value
    }

    func removeItem(_ key: String) async throws {
        values.removeValue(forKey: key)
    }

    func listKeys(prefix: String) async throws -> [String] {
        values.keys.filter { $0.hasPrefix(prefix) }.sorted()
    }

    func waitUntilFirstReadPauses() async {
        if releaseReadContinuation != nil { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            readStarted = continuation
        }
    }

    func resumeFirstRead() {
        releaseReadContinuation?.resume()
        releaseReadContinuation = nil
    }
}



private actor FailingDeleteMemoryAdapter: MemoryStorageAdapter {
    private var values: [String: String] = [:]
    private var shouldFailRemoval = false

    func getItem(_ key: String) async throws -> String? { values[key] }
    func setItem(_ key: String, value: String) async throws { values[key] = value }
    func removeItem(_ key: String) async throws {
        if shouldFailRemoval { throw NSError(domain: "TestStorage", code: 1) }
        values.removeValue(forKey: key)
    }
    func listKeys(prefix: String) async throws -> [String] {
        values.keys.filter { $0.hasPrefix(prefix) }.sorted()
    }
    func failNextRemoval() { shouldFailRemoval = true }
}

final class LocalConversationStoreConcurrencyTests: XCTestCase {
    func testClearWaitsForAnInFlightSaveInsteadOfAllowingHistoryResurrection() async throws {
        let adapter = PausingMemoryAdapter()
        let memoryStore = try MemoryStore(adapter: adapter)
        let store = LocalConversationStore(
            fileURL: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString),
            memoryStore: memoryStore
        )
        let messages = [
            ChatMessage(role: .user, text: "This save starts before clear."),
            ChatMessage(role: .assistant, text: "It must not reappear after clear.")
        ]

        let save = Task { try await store.save(messages) }
        await adapter.waitUntilFirstReadPauses()

        let clear = Task { try await store.clear() }
        await Task.yield()
        await adapter.resumeFirstRead()

        try await save.value
        try await clear.value
        let restored = try await store.load()
        XCTAssertEqual(restored, [])
    }

    func testClearRemovesLegacyCopyBeforeDeletingCurrentRecord() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let legacyURL = directory.appendingPathComponent("local-conversation.json")
        let currentURL = directory.appendingPathComponent("local-conversations.json")
        let legacyMessages = [ChatMessage(role: .user, text: "Legacy conversation")]
        try JSONEncoder().encode(legacyMessages).write(to: legacyURL)

        let adapter = FailingDeleteMemoryAdapter()
        let memoryStore = try MemoryStore(adapter: adapter)
        let store = LocalConversationStore(fileURL: currentURL, legacyFileURL: legacyURL, memoryStore: memoryStore)
        let currentMessages = [ChatMessage(role: .user, text: "Current conversation")]
        let conversation = LocalConversation(title: "Current conversation", messages: currentMessages)
        try await memoryStore.set([conversation], forKey: "local-conversations")
        await adapter.failNextRemoval()

        do {
            try await store.clear()
            XCTFail("Expected the current-record deletion to fail")
        } catch {
            XCTAssertFalse(error.localizedDescription.isEmpty)
        }

        XCTAssertFalse(FileManager.default.fileExists(atPath: legacyURL.path))
        let restoredMessages = try await store.load()
        XCTAssertEqual(restoredMessages, currentMessages)
    }
}
