import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

public enum LocalModelVaultError: Error, Equatable {
    case notAFileURL
    case unsupportedFileType
    case fileTooLarge
    case missingLicenseRecord
    case fileAlreadyImported
    case secureHashUnavailable
    case invalidStoredModel
}

/// Auditable record for a user-supplied local model file.
/// The license identifier is user-provided metadata, not a license verifier.
public struct LocalModelManifest: Codable, Equatable, Sendable {
    public let modelId: String
    public let fileName: String
    public let byteCount: Int64
    public let sha256: String
    public let licenseIdentifier: String
    public let importedAt: Date

    public init(
        modelId: String,
        fileName: String,
        byteCount: Int64,
        sha256: String,
        licenseIdentifier: String,
        importedAt: Date
    ) throws {
        guard !modelId.isEmpty, !fileName.isEmpty, byteCount > 0,
              sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              !licenseIdentifier.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw LocalModelVaultError.invalidStoredModel
        }
        self.modelId = modelId
        self.fileName = fileName
        self.byteCount = byteCount
        self.sha256 = sha256
        self.licenseIdentifier = licenseIdentifier
        self.importedAt = importedAt
    }

    private enum CodingKeys: String, CodingKey {
        case modelId
        case fileName
        case byteCount
        case sha256
        case licenseIdentifier
        case importedAt
    }

    /// Revalidate persisted manifests during decoding; synthesized Codable
    /// initializers would otherwise bypass the public initializer's checks.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            modelId: container.decode(String.self, forKey: .modelId),
            fileName: container.decode(String.self, forKey: .fileName),
            byteCount: container.decode(Int64.self, forKey: .byteCount),
            sha256: container.decode(String.self, forKey: .sha256),
            licenseIdentifier: container.decode(String.self, forKey: .licenseIdentifier),
            importedAt: container.decode(Date.self, forKey: .importedAt)
        )
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(modelId, forKey: .modelId)
        try container.encode(fileName, forKey: .fileName)
        try container.encode(byteCount, forKey: .byteCount)
        try container.encode(sha256, forKey: .sha256)
        try container.encode(licenseIdentifier, forKey: .licenseIdentifier)
        try container.encode(importedAt, forKey: .importedAt)
    }
}

/// Copies selected GGUF files into app-owned storage and fingerprints them
/// incrementally. No network access or third-party inference runtime is used.
public actor LocalModelVault {
    public static let defaultMaximumFileBytes: Int64 = 4 * 1024 * 1024 * 1024

    private let rootURL: URL
    private let maximumFileBytes: Int64
    private let fileManager: FileManager
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    public init(
        rootURL: URL? = nil,
        maximumFileBytes: Int64 = LocalModelVault.defaultMaximumFileBytes,
        fileManager: FileManager = .default
    ) throws {
        guard maximumFileBytes > 0 else { throw LocalModelVaultError.fileTooLarge }
        let base: URL
        if let rootURL {
            base = rootURL
        } else if let supportURL = fileManager.urls(
            for: .applicationSupportDirectory,
            in: .userDomainMask
        ).first {
            base = supportURL.appendingPathComponent("ProjectFreedom/Models", isDirectory: true)
        } else {
            throw LocalModelVaultError.invalidStoredModel
        }
        self.rootURL = base.standardizedFileURL
        self.maximumFileBytes = maximumFileBytes
        self.fileManager = fileManager
        self.encoder = JSONEncoder()
        self.decoder = JSONDecoder()
        self.encoder.dateEncodingStrategy = .iso8601
        self.decoder.dateDecodingStrategy = .iso8601
        try fileManager.createDirectory(at: self.rootURL, withIntermediateDirectories: true)
        #if os(iOS) || os(macOS)
        var directoryURL = self.rootURL
        var resourceValues = URLResourceValues()
        resourceValues.isExcludedFromBackup = true
        try directoryURL.setResourceValues(resourceValues)
        #endif
        #if os(iOS)
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: self.rootURL.path
        )
        #endif
    }

    public func importGGUF(
        from sourceURL: URL,
        licenseIdentifier: String
    ) throws -> LocalModelManifest {
        guard sourceURL.isFileURL else { throw LocalModelVaultError.notAFileURL }
        guard sourceURL.pathExtension.lowercased() == "gguf" else {
            throw LocalModelVaultError.unsupportedFileType
        }
        guard !licenseIdentifier.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw LocalModelVaultError.missingLicenseRecord
        }

        #if os(iOS) || os(macOS)
        let accessed = sourceURL.startAccessingSecurityScopedResource()
        defer { if accessed { sourceURL.stopAccessingSecurityScopedResource() } }
        #endif

        let values = try sourceURL.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true, let size = values.fileSize, size > 0 else {
            throw LocalModelVaultError.invalidStoredModel
        }
        guard Int64(size) <= maximumFileBytes else {
            throw LocalModelVaultError.fileTooLarge
        }

        let headerHandle = try FileHandle(forReadingFrom: sourceURL)
        let magic = try headerHandle.read(upToCount: 4)
        try headerHandle.close()
        guard magic == Data([0x47, 0x47, 0x55, 0x46]) else {
            throw LocalModelVaultError.invalidStoredModel
        }

        let id = UUID().uuidString.lowercased()
        let destination = rootURL.appendingPathComponent(id).appendingPathExtension("gguf")
        let manifestURL = rootURL.appendingPathComponent(id).appendingPathExtension("json")
        guard !fileManager.fileExists(atPath: destination.path) else {
            throw LocalModelVaultError.fileAlreadyImported
        }

        try fileManager.copyItem(at: sourceURL, to: destination)
        do {
            let copiedValues = try destination.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard copiedValues.isRegularFile == true,
                  let copiedSize = copiedValues.fileSize,
                  Int64(copiedSize) == Int64(size) else {
                throw LocalModelVaultError.invalidStoredModel
            }
            let copiedHeader = try FileHandle(forReadingFrom: destination)
            let copiedMagic = try copiedHeader.read(upToCount: 4)
            try copiedHeader.close()
            guard copiedMagic == Data([0x47, 0x47, 0x55, 0x46]) else {
                throw LocalModelVaultError.invalidStoredModel
            }
            let digest = try Self.sha256(fileURL: destination)
            let manifest = try LocalModelManifest(
                modelId: id,
                fileName: destination.lastPathComponent,
                byteCount: Int64(size),
                sha256: digest,
                licenseIdentifier: licenseIdentifier,
                importedAt: Date()
            )
            let encoded = try encoder.encode(manifest)
            try encoded.write(to: manifestURL, options: .atomic)
            return manifest
        } catch {
            try? fileManager.removeItem(at: destination)
            try? fileManager.removeItem(at: manifestURL)
            throw error
        }
    }

    public func listModels() throws -> [LocalModelManifest] {
        let urls = try fileManager.contentsOfDirectory(
            at: rootURL,
            includingPropertiesForKeys: nil
        ).filter { $0.pathExtension == "json" }
        return try urls.compactMap { url in
            let data = try Data(contentsOf: url)
            return try decoder.decode(LocalModelManifest.self, from: data)
        }.sorted { $0.importedAt > $1.importedAt }
    }

    private func validatedModelURL(for manifest: LocalModelManifest) throws -> URL {
        let expectedName = manifest.modelId + ".gguf"
        guard manifest.fileName == expectedName,
              manifest.modelId.range(of: "^[a-f0-9-]{36}$", options: .regularExpression) != nil else {
            throw LocalModelVaultError.invalidStoredModel
        }
        let candidate = rootURL.appendingPathComponent(expectedName).standardizedFileURL
        guard candidate.deletingLastPathComponent() == rootURL,
              fileManager.fileExists(atPath: candidate.path) else {
            throw LocalModelVaultError.invalidStoredModel
        }
        let values = try candidate.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard values.isRegularFile == true, let size = values.fileSize,
              Int64(size) == manifest.byteCount else {
            throw LocalModelVaultError.invalidStoredModel
        }
        guard Int64(size) <= maximumFileBytes else {
            throw LocalModelVaultError.fileTooLarge
        }
        return candidate
    }

    public func modelFileURL(for manifest: LocalModelManifest) throws -> URL {
        let candidate = try validatedModelURL(for: manifest)
        guard try Self.sha256(fileURL: candidate) == manifest.sha256 else {
            throw LocalModelVaultError.invalidStoredModel
        }
        return candidate
    }

    /// Reads and fingerprints the exact mapped snapshot returned to the caller.
    /// This avoids a verify-then-open race without hashing a large model twice.
    public func readModelData(
        for manifest: LocalModelManifest,
        maximumBytes: Int64? = nil
    ) throws -> Data {
        let candidate = try validatedModelURL(for: manifest)
        let values = try candidate.resourceValues(forKeys: [.fileSizeKey])
        guard let size = values.fileSize, Int64(size) == manifest.byteCount else {
            throw LocalModelVaultError.invalidStoredModel
        }
        let allowedBytes = min(maximumBytes ?? maximumFileBytes, maximumFileBytes)
        guard Int64(size) <= allowedBytes else {
            throw LocalModelVaultError.fileTooLarge
        }
        let data = try Data(contentsOf: candidate, options: .mappedIfSafe)
        guard Int64(data.count) == manifest.byteCount,
              try Self.sha256(data: data) == manifest.sha256 else {
            throw LocalModelVaultError.invalidStoredModel
        }
        return data
    }

    public func removeModel(_ manifest: LocalModelManifest) throws {
        let expectedName = manifest.modelId + ".gguf"
        guard manifest.fileName == expectedName,
              manifest.modelId.range(of: "^[a-f0-9-]{36}$", options: .regularExpression) != nil else {
            throw LocalModelVaultError.invalidStoredModel
        }
        let modelURL = rootURL.appendingPathComponent(expectedName).standardizedFileURL
        guard modelURL.deletingLastPathComponent() == rootURL,
              fileManager.fileExists(atPath: modelURL.path) else {
            throw LocalModelVaultError.invalidStoredModel
        }
        let metadataURL = rootURL.appendingPathComponent(manifest.modelId).appendingPathExtension("json")
        try fileManager.removeItem(at: modelURL)
        if fileManager.fileExists(atPath: metadataURL.path) {
            try fileManager.removeItem(at: metadataURL)
        }
    }

    private static func sha256(data: Data) throws -> String {
        #if canImport(CryptoKit)
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        #else
        throw LocalModelVaultError.secureHashUnavailable
        #endif
    }

    private static func sha256(fileURL: URL) throws -> String {
        #if canImport(CryptoKit)
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
        #else
        throw LocalModelVaultError.secureHashUnavailable
        #endif
    }
}
