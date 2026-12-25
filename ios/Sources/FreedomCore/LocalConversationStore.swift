import Foundation

public enum LocalConversationStoreError: Error, Equatable {
    case invalidMessage
    case historyTooLarge
    case conversationLimitReached
}

public struct LocalConversation: Identifiable, Codable, Equatable, Sendable {
    public let id: UUID
    public var title: String
    public let createdAt: Date
    public var updatedAt: Date
    public var messages: [ChatMessage]

    public init(
        id: UUID = UUID(),
        title: String = "New chat",
        createdAt: Date = .now,
        updatedAt: Date = .now,
        messages: [ChatMessage] = []
    ) {
        self.id = id
        self.title = title
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.messages = messages
    }
}

/// PocketPal conversations remain local and independent of cloud sign-in.
/// Persistence now goes through the shared provider-neutral MemoryStore contract.
public actor LocalConversationStore {
    public static let maximumConversations = 50
    public static let maximumMessages = 200
    public static let maximumMessageUTF16Length = 12_000
    public static let maximumFileBytes = 1_000_000

    private let fileURL: URL
    private let legacyFileURL: URL
    private let memoryStore: MemoryStore
    private let storageKey = "local-conversations"
    private var mutationInProgress = false
    private var mutationWaiters: [CheckedContinuation<Void, Never>] = []

    public init(fileURL: URL? = nil, legacyFileURL: URL? = nil, memoryStore: MemoryStore? = nil) {
        let resolvedFileURL: URL
        let resolvedLegacyURL: URL
        if let fileURL {
            resolvedFileURL = fileURL
            resolvedLegacyURL = legacyFileURL ??
                fileURL.deletingLastPathComponent().appendingPathComponent("local-conversation.json")
        } else {
            let root = FileManager.default.urls(
                for: .applicationSupportDirectory,
                in: .userDomainMask
            ).first ?? FileManager.default.temporaryDirectory
            let directory = root.appendingPathComponent("ProjectFreedom", isDirectory: true)
            resolvedFileURL = directory.appendingPathComponent("local-conversations.json")
            resolvedLegacyURL = legacyFileURL ?? directory.appendingPathComponent("local-conversation.json")
        }
        self.fileURL = resolvedFileURL
        self.legacyFileURL = resolvedLegacyURL
        if let memoryStore {
            self.memoryStore = memoryStore
        } else {
            self.memoryStore = try! MemoryStore(
                adapter: SingleFileMemoryStorageAdapter(fileURL: resolvedFileURL),
                namespace: "project-freedom",
                maximumBytes: Self.maximumFileBytes
            )
        }
    }

    private func acquireMutation() async {
        if !mutationInProgress {
            mutationInProgress = true
            return
        }
        await withCheckedContinuation { continuation in
            mutationWaiters.append(continuation)
        }
    }

    private func releaseMutation() {
        if mutationWaiters.isEmpty {
            mutationInProgress = false
        } else {
            mutationWaiters.removeFirst().resume()
        }
    }

    public func loadConversations() async throws -> [LocalConversation] {
        await acquireMutation()
        defer { releaseMutation() }
        return try await loadConversationsUnlocked()
    }

    private func loadConversationsUnlocked() async throws -> [LocalConversation] {
        do {
            if let conversations = try await memoryStore.get([LocalConversation].self, forKey: storageKey) {
                guard conversations.count <= Self.maximumConversations,
                      conversations.allSatisfy({ Self.valid($0.messages) }) else {
                    throw LocalConversationStoreError.invalidMessage
                }
                return conversations.sorted { $0.updatedAt > $1.updatedAt }
            }
        } catch MemoryStoreError.corruptRecord {
            throw LocalConversationStoreError.invalidMessage
        } catch MemoryStoreError.valueTooLarge {
            throw LocalConversationStoreError.historyTooLarge
        }

        guard FileManager.default.fileExists(atPath: legacyFileURL.path) else { return [] }
        let data = try Data(contentsOf: legacyFileURL)
        guard data.count <= Self.maximumFileBytes else {
            throw LocalConversationStoreError.historyTooLarge
        }
        let messages = try JSONDecoder().decode([ChatMessage].self, from: data)
        guard Self.valid(messages) else { throw LocalConversationStoreError.invalidMessage }
        guard !messages.isEmpty else { return [] }

        let firstUserMessage = messages.first(where: { $0.role == .user })?.text ?? ""
        let title = firstUserMessage.isEmpty ? "Previous conversation" : String(firstUserMessage.prefix(60))
        let conversation = LocalConversation(title: title, messages: Array(messages.suffix(Self.maximumMessages)))
        try await persist([conversation])
        // Only remove the legacy file after the shared store has safely persisted it.
        try? FileManager.default.removeItem(at: legacyFileURL)
        return [conversation]
    }

    public func createConversation() async throws -> LocalConversation {
        await acquireMutation()
        defer { releaseMutation() }
        var conversations = try await loadConversationsUnlocked()
        guard conversations.count < Self.maximumConversations else {
            throw LocalConversationStoreError.conversationLimitReached
        }
        let conversation = LocalConversation()
        conversations.insert(conversation, at: 0)
        try await persist(conversations)
        return conversation
    }

    @discardableResult
    public func save(_ messages: [ChatMessage], for conversationID: UUID) async throws -> LocalConversation {
        await acquireMutation()
        defer { releaseMutation() }
        return try await saveUnlocked(messages, for: conversationID)
    }

    private func saveUnlocked(_ messages: [ChatMessage], for conversationID: UUID) async throws -> LocalConversation {
        let bounded = Array(messages.suffix(Self.maximumMessages))
        guard Self.valid(bounded) else { throw LocalConversationStoreError.invalidMessage }

        var conversations = try await loadConversationsUnlocked()
        let now = Date.now
        let firstUserMessage = bounded.first(where: { $0.role == .user })?.text ?? ""
        let generatedTitle = String(firstUserMessage.prefix(60))
        if let index = conversations.firstIndex(where: { $0.id == conversationID }) {
            var conversation = conversations.remove(at: index)
            if conversation.title == "New chat", !generatedTitle.isEmpty {
                conversation.title = generatedTitle
            }
            conversation.messages = bounded
            conversation.updatedAt = now
            conversations.insert(conversation, at: 0)
            try await persist(conversations)
            return conversation
        }

        guard conversations.count < Self.maximumConversations else {
            throw LocalConversationStoreError.conversationLimitReached
        }
        let conversation = LocalConversation(
            id: conversationID,
            title: generatedTitle.isEmpty ? "New chat" : generatedTitle,
            createdAt: now,
            updatedAt: now,
            messages: bounded
        )
        conversations.insert(conversation, at: 0)
        try await persist(conversations)
        return conversation
    }

    // Backward-compatible single-thread accessors for older app call sites.
    public func load() async throws -> [ChatMessage] {
        try await loadConversations().first?.messages ?? []
    }

    public func save(_ messages: [ChatMessage]) async throws {
        await acquireMutation()
        defer { releaseMutation() }
        let conversations = try await loadConversationsUnlocked()
        let id = conversations.first?.id ?? UUID()
        _ = try await saveUnlocked(messages, for: id)
    }

    public func clear() async throws {
        await acquireMutation()
        defer { releaseMutation() }
        // Remove the legacy copy first. If that fails, keep the current record
        // intact so a later launch cannot resurrect history after a partial clear.
        if FileManager.default.fileExists(atPath: legacyFileURL.path) {
            try FileManager.default.removeItem(at: legacyFileURL)
        }
        try await memoryStore.delete(storageKey)
    }

    private func persist(_ conversations: [LocalConversation]) async throws {
        do {
            try await memoryStore.set(conversations, forKey: storageKey)
        } catch MemoryStoreError.valueTooLarge {
            throw LocalConversationStoreError.historyTooLarge
        } catch MemoryStoreError.corruptRecord {
            // A damaged history must be explicitly cleared; never replace it implicitly.
            throw LocalConversationStoreError.invalidMessage
        }
    }

    private static func valid(_ messages: [ChatMessage]) -> Bool {
        messages.count <= maximumMessages &&
            messages.allSatisfy { !$0.text.isEmpty && $0.text.utf16.count <= maximumMessageUTF16Length }
    }
}
