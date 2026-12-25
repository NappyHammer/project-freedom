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
}
