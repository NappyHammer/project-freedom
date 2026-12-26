import Foundation
import Combine
import FreedomCore

/// Shared owner for the first-party on-device model engine.
/// The Local Models screen and the main conversation use the same loaded model.
@MainActor
final class LocalModelSession: ObservableObject {
    @Published private(set) var models: [LocalModelManifest] = []
    @Published private(set) var activeModelID: String?
    @Published private(set) var activeModelInfo: FreedomLocalLlamaEngine.ModelInfo?
    @Published private(set) var isPrepared = false

    private var vault: LocalModelVault?
    private var engine: FreedomLocalLlamaEngine?

    var isReady: Bool { engine != nil && activeModelID != nil }

    func prepare() async throws {
        if vault == nil {
            vault = try LocalModelVault()
        }
        guard let vault else { throw LocalModelVaultError.invalidStoredModel }
        models = try await vault.listModels()
        isPrepared = true
    }

    @discardableResult
    func importModel(from url: URL, licenseIdentifier: String) async throws -> LocalModelManifest {
        try await prepare()
        guard let vault else { throw LocalModelVaultError.invalidStoredModel }
        let manifest = try await vault.importGGUF(from: url, licenseIdentifier: licenseIdentifier)
        models = try await vault.listModels()
        return manifest
    }

    @discardableResult
    func loadModel(_ manifest: LocalModelManifest) async throws -> FreedomLocalLlamaEngine.ModelInfo {
        try await prepare()
        guard let vault else { throw LocalModelVaultError.invalidStoredModel }
        let target: FreedomLocalLlamaEngine
        if let engine {
            target = engine
        } else {
            target = try FreedomLocalLlamaEngine()
        }

        // FreedomLocalLlamaEngine builds and validates the replacement before
        // swapping its active transformer. Keep the old session metadata until
        // that load succeeds so a bad model never destroys a working session.

        let info = try await target.load(manifest: manifest, from: vault)
        engine = target
        activeModelID = manifest.modelId
        activeModelInfo = info
        return info
    }

    func generate(prompt: String, maximumNewTokens: Int = 96) async throws -> String {
        guard let engine, activeModelID != nil else {
            throw FreedomLocalInferenceError.modelNotLoaded
        }
        return try await engine.generate(prompt: prompt, maximumNewTokens: maximumNewTokens)
    }

    /// Formats a bounded recent transcript for the currently loaded model.
    /// Model-specific GGUF chat-template rendering remains a separate capability.
    func generate(messages: [ChatMessage], maximumNewTokens: Int = 160) async throws -> String {
        guard let activeModelInfo else { throw FreedomLocalInferenceError.modelNotLoaded }
        let header = "You are Project Freedom, a helpful personal AI assistant. Be accurate, clear, and honest about limitations.\n\n"
        let footer = "\nAssistant:"
        var transcript = messages.suffix(12).map { message in
            (message.role == .user ? "User: " : "Assistant: ") + message.text
        }
        let maximumBytes = min(activeModelInfo.contextLength * 16, 1_048_576)

        func makePrompt() -> String {
            header + transcript.joined(separator: "\n\n") + footer
        }
        while transcript.count > 1 && makePrompt().utf8.count > maximumBytes {
            transcript.removeFirst()
        }
        let prompt = makePrompt()
        guard prompt.utf8.count <= maximumBytes else {
            throw FreedomLocalInferenceError.invalidGenerationLimit
        }
        return try await generate(prompt: prompt, maximumNewTokens: maximumNewTokens)
    }

    func inspectModel(_ manifest: LocalModelManifest) async throws -> GGUFModelInspection {
        try await prepare()
        guard let vault else { throw LocalModelVaultError.invalidStoredModel }
        let verifiedURL = try await vault.modelFileURL(for: manifest)
        return try await Task.detached(priority: .utility) {
            try GGUFInspector.inspect(fileURL: verifiedURL)
        }.value
    }

    func unloadModel() async {
        await engine?.unload()
        engine = nil
        activeModelID = nil
        activeModelInfo = nil
    }

    func deleteModel(_ manifest: LocalModelManifest) async throws {
        try await prepare()
        guard let vault else { throw LocalModelVaultError.invalidStoredModel }
        if activeModelID == manifest.modelId {
            await unloadModel()
        }
        try await vault.removeModel(manifest)
        models = try await vault.listModels()
    }
}
