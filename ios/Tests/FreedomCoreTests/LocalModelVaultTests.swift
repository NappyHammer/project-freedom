import XCTest
@testable import FreedomCore

final class LocalModelVaultTests: XCTestCase {
    #if os(iOS) || os(macOS)
    func testModelVaultDirectoryIsExcludedFromDeviceBackups() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        _ = try LocalModelVault(rootURL: root)
        let values = try root.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
    }
    #endif

    func testManifestRequiresDigestAndLicenseRecord() throws {
        XCTAssertThrowsError(try LocalModelManifest(
            modelId: "abc",
            fileName: "model.gguf",
            byteCount: 10,
            sha256: "not-a-digest",
            licenseIdentifier: "MIT",
            importedAt: Date()
        ))
        XCTAssertThrowsError(try LocalModelManifest(
            modelId: "abc",
            fileName: "model.gguf",
            byteCount: 10,
            sha256: String(repeating: "a", count: 64),
            licenseIdentifier: "  ",
            importedAt: Date()
        ))
    }

    func testListModelsRejectsInvalidPersistedManifest() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let modelID = UUID().uuidString.lowercased()
        let invalidManifest: [String: Any] = [
            "modelId": modelID,
            "fileName": modelID + ".gguf",
            "byteCount": 12,
            "sha256": "not-a-valid-sha256",
            "licenseIdentifier": "Apache-2.0",
            "importedAt": ISO8601DateFormatter().string(from: Date())
        ]
        let manifestURL = root.appendingPathComponent(modelID).appendingPathExtension("json")
        let data = try JSONSerialization.data(withJSONObject: invalidManifest)
        try data.write(to: manifestURL)

        let vault = try LocalModelVault(rootURL: root)
        do {
            _ = try await vault.listModels()
            XCTFail("Persisted manifests must be validated when decoded.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .invalidStoredModel)
        }
    }

    func testVaultRejectsNonGGUFAndMissingLicenseBeforeCopying() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let vault = try LocalModelVault(rootURL: root)
        let source = root.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".txt")
        try Data("not a model".utf8).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }

        do {
            _ = try await vault.importGGUF(from: source, licenseIdentifier: "MIT")
            XCTFail("Expected unsupported extension to be rejected.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .unsupportedFileType)
        }
        let models = try await vault.listModels()
        XCTAssertEqual(models, [])
    }

    func testVaultRejectsOversizedModelFiles() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let source = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        try Data(repeating: 0, count: 32).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }
        let vault = try LocalModelVault(rootURL: root, maximumFileBytes: 16)

        do {
            _ = try await vault.importGGUF(from: source, licenseIdentifier: "MIT")
            XCTFail("Expected size limit to be enforced.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .fileTooLarge)
        }
    }

    func testRejectsFileWithGGUFExtensionButInvalidMagic() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let source = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        try Data(repeating: 0, count: 32).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }
        let vault = try LocalModelVault(rootURL: root)

        do {
            _ = try await vault.importGGUF(from: source, licenseIdentifier: "Apache-2.0")
            XCTFail("Expected invalid GGUF magic to be rejected.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .invalidStoredModel)
        }
    }

#if canImport(CryptoKit)
    func testStoredModelFingerprintDetectsFileTampering() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let source = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString + ".gguf")
        try Data([0x47, 0x47, 0x55, 0x46, 1, 2, 3, 4]).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }
        let vault = try LocalModelVault(rootURL: root)
        let manifest = try await vault.importGGUF(from: source, licenseIdentifier: "Apache-2.0")
        let storedURL = try await vault.modelFileURL(for: manifest)
        let verifiedSnapshot = try await vault.readModelData(for: manifest)
        XCTAssertEqual(verifiedSnapshot, Data([0x47, 0x47, 0x55, 0x46, 1, 2, 3, 4]))
        let constrainedVault = try LocalModelVault(rootURL: root, maximumFileBytes: 4)
        do {
            _ = try await constrainedVault.readModelData(for: manifest)
            XCTFail("The vault's own file-size budget must apply even when the caller omits a per-read limit.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .fileTooLarge)
        }
        do {
            _ = try await constrainedVault.modelFileURL(for: manifest)
            XCTFail("Resolving a model URL must not bypass the vault's configured file-size budget.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .fileTooLarge)
        }
        do {
            _ = try await constrainedVault.readModelData(for: manifest, maximumBytes: 1024)
            XCTFail("A per-read override must not exceed the vault's configured file-size budget.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .fileTooLarge)
        }
        do {
            _ = try await vault.readModelData(for: manifest, maximumBytes: 4)
            XCTFail("Expected the verified read size limit to be enforced.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .fileTooLarge)
        }
        try Data([0x47, 0x47, 0x55, 0x46, 9, 9, 9, 9]).write(to: storedURL)

        do {
            _ = try await vault.modelFileURL(for: manifest)
            XCTFail("Expected modified model bytes to fail fingerprint verification.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .invalidStoredModel)
        }
        do {
            _ = try await vault.readModelData(for: manifest)
            XCTFail("The exact bytes returned for inference must also pass the stored fingerprint.")
        } catch {
            XCTAssertEqual(error as? LocalModelVaultError, .invalidStoredModel)
        }
        try await vault.removeModel(manifest)
        XCTAssertFalse(FileManager.default.fileExists(atPath: storedURL.path))
        let remaining = try await vault.listModels()
        XCTAssertTrue(remaining.isEmpty)
    }
#endif
}
