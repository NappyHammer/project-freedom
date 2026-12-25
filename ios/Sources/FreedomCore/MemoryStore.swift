import Foundation

public enum MemoryStoreError: Error, Equatable {
    case invalidNamespace
    case invalidKey
    case invalidAdapterValue
    case corruptRecord
    case valueTooLarge
}

/// Adapter contract shared by platform-specific local persistence implementations.
/// Values are opaque JSON strings; this protocol has no cloud/provider dependency.
public protocol MemoryStorageAdapter: Sendable {
    func getItem(_ key: String) async throws -> String?
    func setItem(_ key: String, value: String) async throws
    func removeItem(_ key: String) async throws
    func listKeys(prefix: String) async throws -> [String]
}

public actor MemoryStore {
    public static let defaultMaximumBytes = 1_048_576
    private static let keyPattern = try! NSRegularExpression(pattern: "^[a-z0-9][a-z0-9._-]{0,127}$")

    private let adapter: any MemoryStorageAdapter
    private let namespace: String
    private let maximumBytes: Int
    private var prefix: String { namespace + ":" }

    public init(
        adapter: any MemoryStorageAdapter,
        namespace: String = "project-freedom",
        maximumBytes: Int = MemoryStore.defaultMaximumBytes
    ) throws {
        guard Self.validIdentifier(namespace) else { throw MemoryStoreError.invalidNamespace }
        guard (1...10_485_760).contains(maximumBytes) else { throw MemoryStoreError.valueTooLarge }
        self.adapter = adapter
        self.namespace = namespace
        self.maximumBytes = maximumBytes
    }

    public func get<T: Decodable>(_ type: T.Type = T.self, forKey key: String, default fallback: T? = nil) async throws -> T? {
        let raw = try await adapter.getItem(qualifiedKey(key))
        guard let raw else { return fallback }
        guard let data = raw.data(using: .utf8) else { throw MemoryStoreError.invalidAdapterValue }
        guard data.count <= maximumBytes else { throw MemoryStoreError.valueTooLarge }
        do { return try JSONDecoder().decode(type, from: data) }
        catch { throw MemoryStoreError.corruptRecord }
    }

    @discardableResult
    public func set<T: Encodable>(_ value: T, forKey key: String) async throws -> T {
        let qualified = try qualifiedKey(key)
        if let existing = try await adapter.getItem(qualified) {
            guard let data = existing.data(using: .utf8) else { throw MemoryStoreError.invalidAdapterValue }
            do { _ = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) }
            catch { throw MemoryStoreError.corruptRecord }
        }
        let encoder = JSONEncoder()
        let data = try encoder.encode(value)
        guard data.count <= maximumBytes, let serialized = String(data: data, encoding: .utf8) else {
            throw MemoryStoreError.valueTooLarge
        }
        try await adapter.setItem(qualified, value: serialized)
        return value
    }

    public func delete(_ key: String) async throws {
        try await adapter.removeItem(qualifiedKey(key))
    }

    public func list() async throws -> [String] {
        try await adapter.listKeys(prefix: prefix)
            .filter { $0.hasPrefix(prefix) }
            .map { String($0.dropFirst(prefix.count)) }
            .filter(Self.validIdentifier)
            .sorted()
    }

    @discardableResult
    public func clear() async throws -> Int {
        let keys = try await list()
        for key in keys { try await delete(key) }
        return keys.count
    }

    private func qualifiedKey(_ key: String) throws -> String {
        guard Self.validIdentifier(key) else { throw MemoryStoreError.invalidKey }
        return prefix + key
    }

    private static func validIdentifier(_ value: String) -> Bool {
        let range = NSRange(value.startIndex..<value.endIndex, in: value)
        return keyPattern.firstMatch(in: value, range: range) != nil
    }
}

/// App-local file adapter. On iOS, records use file protection and private permissions.
public actor FileMemoryStorageAdapter: MemoryStorageAdapter {
    private let directoryURL: URL

    public init(directoryURL: URL? = nil) {
        if let directoryURL {
            self.directoryURL = directoryURL
        } else {
            let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.directoryURL = support.appendingPathComponent("ProjectFreedom/Memory", isDirectory: true)
        }
    }

    public func getItem(_ key: String) async throws -> String? {
        let url = try recordURL(for: key)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data = try Data(contentsOf: url)
        guard let value = String(data: data, encoding: .utf8) else {
            throw MemoryStoreError.invalidAdapterValue
        }
        return value
    }

    public func setItem(_ key: String, value: String) async throws {
        let url = try recordURL(for: key)
        try prepareDirectory()
        guard let data = value.data(using: .utf8) else { throw MemoryStoreError.invalidAdapterValue }
        try data.write(to: url, options: .atomic)
        try protect(url)
    }

    public func removeItem(_ key: String) async throws {
        let url = try recordURL(for: key)
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }

    public func listKeys(prefix: String) async throws -> [String] {
        try prepareDirectory()
        let names = try FileManager.default.contentsOfDirectory(atPath: directoryURL.path)
        return names.filter { $0.hasSuffix(".memory") }
            .compactMap { name -> String? in
                let encoded = String(name.dropLast(".memory".count))
                let base64 = encoded.replacingOccurrences(of: "_", with: "/")
                    .replacingOccurrences(of: "-", with: "+")
                let padded = base64 + String(repeating: "=", count: (4 - base64.count % 4) % 4)
                guard let data = Data(base64Encoded: padded),
                      let key = String(data: data, encoding: .utf8),
                      key.hasPrefix(prefix) else { return nil }
                return key
            }.sorted()
    }

    private func recordURL(for key: String) throws -> URL {
        guard !key.isEmpty, key.utf8.count <= 300,
              key.range(of: "^[a-z0-9][a-z0-9._:-]*$", options: .regularExpression) != nil else {
            throw MemoryStoreError.invalidKey
        }
        let encoded = Data(key.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "=", with: "")
        return directoryURL.appendingPathComponent(encoded + ".memory", isDirectory: false)
    }

    private func prepareDirectory() throws {
        try FileManager.default.createDirectory(
            at: directoryURL,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directoryURL.path)
    }

    private func protect(_ url: URL) throws {
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        #if os(iOS)
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: url.path
        )
        #endif
    }
}


/// Compatibility adapter that maps one namespaced memory record to an existing
/// JSON file. It lets established app stores adopt MemoryStore without moving
/// or rewriting their on-disk data during the first migration.
public actor SingleFileMemoryStorageAdapter: MemoryStorageAdapter {
    private let fileURL: URL
    private let recordKey: String

    public init(fileURL: URL, recordKey: String = "project-freedom:local-conversations") {
        self.fileURL = fileURL
        self.recordKey = recordKey
    }

    public func getItem(_ key: String) async throws -> String? {
        guard key == recordKey else { throw MemoryStoreError.invalidKey }
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return nil }
        let data = try Data(contentsOf: fileURL)
        guard let value = String(data: data, encoding: .utf8) else {
            throw MemoryStoreError.invalidAdapterValue
        }
        return value
    }

    public func setItem(_ key: String, value: String) async throws {
        guard key == recordKey else { throw MemoryStoreError.invalidKey }
        guard let data = value.data(using: .utf8) else { throw MemoryStoreError.invalidAdapterValue }
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(),
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try data.write(to: fileURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        #if os(iOS)
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: fileURL.path
        )
        #endif
    }

    public func removeItem(_ key: String) async throws {
        guard key == recordKey else { throw MemoryStoreError.invalidKey }
        if FileManager.default.fileExists(atPath: fileURL.path) {
            try FileManager.default.removeItem(at: fileURL)
        }
    }

    public func listKeys(prefix: String) async throws -> [String] {
        guard recordKey.hasPrefix(prefix),
              FileManager.default.fileExists(atPath: fileURL.path) else { return [] }
        return [recordKey]
    }
}
