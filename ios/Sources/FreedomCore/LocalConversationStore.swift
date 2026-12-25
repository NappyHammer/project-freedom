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

/// Persists PocketPal conversations on this device, independently of cloud sign-in.
/// Local conversations never sync to the Freedom Worker.
public actor LocalConversationStore {
    public static let maximumConversations = 50
    public static let maximumMessages = 200
    public static let maximumMessageUTF16Length = 12_000
    public static let maximumFileBytes = 1_000_000

    private let fileURL: URL
    private let legacyFileURL: URL

    public init(fileURL: URL? = nil, legacyFileURL: URL? = nil) {
        if let fileURL {
            self.fileURL = fileURL
            self.legacyFileURL = legacyFileURL ??
                fileURL.deletingLastPathComponent().appendingPathComponent("local-conversation.json")
        } else {
            let root = FileManager.default.urls(
                for: .applicationSupportDirectory,
                in: .userDomainMask
            ).first ?? FileManager.default.temporaryDirectory
            let directory = root.appendingPathComponent("ProjectFreedom", isDirectory: true)
            self.fileURL = directory.appendingPathComponent("local-conversations.json")
            self.legacyFileURL = legacyFileURL ?? directory.appendingPathComponent("local-conversation.json")
        }
    }

    public func loadConversations() throws -> [LocalConversation] {
        if FileManager.default.fileExists(atPath: fileURL.path) {
            let data = try Data(contentsOf: fileURL)
            guard data.count <= Self.maximumFileBytes else {
                throw LocalConversationStoreError.historyTooLarge
            }
            let conversations = try JSONDecoder().decode([LocalConversation].self, from: data)
            guard conversations.count <= Self.maximumConversations,
                  conversations.allSatisfy({ Self.valid($0.messages) }) else {
                throw LocalConversationStoreError.invalidMessage
            }
            return conversations.sorted { $0.updatedAt > $1.updatedAt }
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
        try persist([conversation])
        // The migrated copy is now safely persisted with current file protection.
        // Remove the legacy file so old chat data is not left behind in a second location.
        try? FileManager.default.removeItem(at: legacyFileURL)
        return [conversation]
    }

    public func createConversation() throws -> LocalConversation {
        var conversations = try loadConversations()
        guard conversations.count < Self.maximumConversations else {
            throw LocalConversationStoreError.conversationLimitReached
        }
        let conversation = LocalConversation()
        conversations.insert(conversation, at: 0)
        try persist(conversations)
        return conversation
    }

    @discardableResult
    public func save(_ messages: [ChatMessage], for conversationID: UUID) throws -> LocalConversation {
        let bounded = Array(messages.suffix(Self.maximumMessages))
        guard Self.valid(bounded) else { throw LocalConversationStoreError.invalidMessage }

        var conversations = try loadConversations()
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
            try persist(conversations)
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
        try persist(conversations)
        return conversation
    }

    // Backward-compatible single-thread accessors for older app call sites.
    public func load() throws -> [ChatMessage] {
        try loadConversations().first?.messages ?? []
    }

    public func save(_ messages: [ChatMessage]) throws {
        let conversations = try loadConversations()
        let id = conversations.first?.id ?? UUID()
        _ = try save(messages, for: id)
    }

    public func clear() throws {
        for url in [fileURL, legacyFileURL] where FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }

    private func persist(_ conversations: [LocalConversation]) throws {
        let data = try JSONEncoder().encode(conversations)
        guard data.count <= Self.maximumFileBytes else {
            throw LocalConversationStoreError.historyTooLarge
        }
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try data.write(to: fileURL, options: .atomic)
        #if os(iOS)
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: fileURL.path
        )
        #endif
    }

    private static func valid(_ messages: [ChatMessage]) -> Bool {
        messages.count <= maximumMessages &&
            messages.allSatisfy { !$0.text.isEmpty && $0.text.utf16.count <= maximumMessageUTF16Length }
    }
}
