import XCTest
@testable import FreedomCore

final class LocalModelVaultTests: XCTestCase {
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
        try Data([0x47, 0x47, 0x55, 0x46, 9, 9, 9, 9]).write(to: storedURL)

        do {
            _ = try await vault.modelFileURL(for: manifest)
            XCTFail("Expected modified model bytes to fail fingerprint verification.")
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
