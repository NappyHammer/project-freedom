import Foundation

public enum LocalConversationStoreError: Error, Equatable {
    case invalidMessage
    case historyTooLarge
}

/// Persists the unauthenticated, on-device conversation only.
/// The store never syncs local messages to the Freedom Worker.
public actor LocalConversationStore {
    public static let maximumMessages = 200
    public static let maximumMessageUTF16Length = 12_000
    public static let maximumFileBytes = 1_000_000

    private let fileURL: URL

    public init(fileURL: URL? = nil) {
        if let fileURL {
            self.fileURL = fileURL
        } else {
            let root = FileManager.default.urls(
                for: .applicationSupportDirectory,
                in: .userDomainMask
            ).first ?? FileManager.default.temporaryDirectory
            self.fileURL = root
                .appendingPathComponent("ProjectFreedom", isDirectory: true)
                .appendingPathComponent("local-conversation.json")
        }
    }

    public func load() throws -> [ChatMessage] {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return [] }
        let data = try Data(contentsOf: fileURL)
        guard data.count <= Self.maximumFileBytes else {
            throw LocalConversationStoreError.historyTooLarge
        }
        let messages = try JSONDecoder().decode([ChatMessage].self, from: data)
        guard messages.allSatisfy({ $0.text.utf16.count <= Self.maximumMessageUTF16Length }) else {
            throw LocalConversationStoreError.invalidMessage
        }
        return Array(messages.suffix(Self.maximumMessages))
    }

    public func save(_ messages: [ChatMessage]) throws {
        let bounded = Array(messages.suffix(Self.maximumMessages))
        guard bounded.allSatisfy({ !$0.text.isEmpty && $0.text.utf16.count <= Self.maximumMessageUTF16Length }) else {
            throw LocalConversationStoreError.invalidMessage
        }
        let data = try JSONEncoder().encode(bounded)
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

    public func clear() throws {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        try FileManager.default.removeItem(at: fileURL)
    }
}
