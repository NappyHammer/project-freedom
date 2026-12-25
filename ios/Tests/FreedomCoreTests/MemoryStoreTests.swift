import XCTest
@testable import FreedomCore

final class MemoryStoreTests: XCTestCase {
    func testFileAdapterPersistsNamespacedJSONAcrossInstances() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let first = try MemoryStore(adapter: FileMemoryStorageAdapter(directoryURL: directory))
        try await first.set(["local", "private"], forKey: "notes")
        let second = try MemoryStore(adapter: FileMemoryStorageAdapter(directoryURL: directory))
        let values = try await second.get([String].self, forKey: "notes")
        XCTAssertEqual(values, ["local", "private"])
    }

    func testNamespacesAndClearAreIsolated() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let adapter = FileMemoryStorageAdapter(directoryURL: directory)
        let first = try MemoryStore(adapter: adapter, namespace: "first")
        let second = try MemoryStore(adapter: adapter, namespace: "second")
        try await first.set(["a"], forKey: "notes")
        try await second.set(["b"], forKey: "notes")
        let cleared = try await first.clear()
        let firstValues = try await first.get([String].self, forKey: "notes", default: [])
        let secondValues = try await second.get([String].self, forKey: "notes")
        XCTAssertEqual(cleared, 1)
        XCTAssertEqual(firstValues, [])
        XCTAssertEqual(secondValues, ["b"])
    }

    func testCorruptRecordIsNotSilentlyOverwritten() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let adapter = FileMemoryStorageAdapter(directoryURL: directory)
        try await adapter.setItem("project-freedom:notes", value: "{broken")
        let store = try MemoryStore(adapter: adapter)
        do {
            try await store.set(["replacement"], forKey: "notes")
            XCTFail("Expected corrupt record rejection")
        } catch let error as MemoryStoreError {
            XCTAssertEqual(error, .corruptRecord)
        }
        let preserved = try await adapter.getItem("project-freedom:notes")
        XCTAssertEqual(preserved, "{broken")
    }

    func testInvalidIdentifiersAreRejected() throws {
        XCTAssertThrowsError(try MemoryStore(adapter: FileMemoryStorageAdapter(), namespace: "../bad"))
    }
}
