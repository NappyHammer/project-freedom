import SwiftUI
import UniformTypeIdentifiers
import FreedomCore

struct LocalModelsView: View {
    @State private var vault: LocalModelVault?
    @State private var models: [LocalModelManifest] = []
    @State private var modelDetails: [String: String] = [:]
    @State private var licenseIdentifier = ""
    @State private var isImporting = false
    @State private var isWorking = false
    @State private var pendingDelete: LocalModelManifest?
    @State private var errorMessage: String?
    @State private var statusMessage: String?

    private var ggufType: UTType {
        UTType(filenameExtension: "gguf") ?? .data
    }

    var body: some View {
        List {
            Section {
                Text("Choose a GGUF model file from Files. Freedom copies it into private app storage and calculates its SHA-256 fingerprint on this device. Model files are not uploaded.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                TextField("Model license (for example, Apache-2.0)", text: $licenseIdentifier)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button {
                    isImporting = true
                } label: {
                    Label("Import GGUF model", systemImage: "square.and.arrow.down")
                }
                .disabled(isWorking || vault == nil ||
                          licenseIdentifier.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } header: {
                Text("Import")
            } footer: {
                Text("The license field is an audit record you provide; Freedom does not automatically determine legal rights from a model file.")
            }

            Section("On-device model files") {
                if models.isEmpty {
                    ContentUnavailableView(
                        "No models imported",
                        systemImage: "shippingbox",
                        description: Text("Import a GGUF file to keep a verified local copy on this device.")
                    )
                } else {
                    ForEach(models, id: \.modelId) { model in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(model.fileName).font(.headline)
                            Text(ByteCountFormatter.string(fromByteCount: model.byteCount, countStyle: .file))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text("SHA-256  " + String(model.sha256.prefix(16)) + "…")
                                .font(.caption.monospaced())
                                .foregroundStyle(.secondary)
                            Label(model.licenseIdentifier, systemImage: "doc.text")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if let detail = modelDetails[model.modelId] {
                                Text(detail)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            HStack {
                                Button("Inspect GGUF") {
                                    Task { await inspectModel(model) }
                                }
                                .font(.caption)
                                .disabled(isWorking)
                                Spacer()
                                Button("Delete model", role: .destructive) {
                                    pendingDelete = model
                                }
                                .font(.caption)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
            }

            Section {
                Label("Local storage only", systemImage: "lock.shield")
                    .foregroundStyle(.secondary)
                Text("Model import and fingerprinting are implemented. Connecting the native model vault to the full on-device inference engine is still in development; importing a file does not yet make it available for chat.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .navigationTitle("Local Models")
        .navigationBarTitleDisplayMode(.inline)
        .overlay {
            if isWorking { ProgressView("Working…") }
        }
        .task { await prepareVault() }
        .fileImporter(
            isPresented: $isImporting,
            allowedContentTypes: [ggufType],
            allowsMultipleSelection: false
        ) { result in
            switch result {
            case .success(let urls):
                guard let url = urls.first else { return }
                Task { await importModel(from: url) }
            case .failure(let error):
                errorMessage = error.localizedDescription
            }
        }
        .confirmationDialog(
            "Delete this local model?",
            isPresented: Binding(
                get: { pendingDelete != nil },
                set: { if !$0 { pendingDelete = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button("Delete model", role: .destructive) {
                guard let model = pendingDelete else { return }
                pendingDelete = nil
                Task { await deleteModel(model) }
            }
            Button("Cancel", role: .cancel) { pendingDelete = nil }
        } message: {
            Text("This removes the app's local copy. The original file in Files is not changed.")
        }
        .alert("Local Models", isPresented: Binding(
            get: { errorMessage != nil },
            set: { if !$0 { errorMessage = nil } }
        )) {
            Button("OK", role: .cancel) { errorMessage = nil }
        } message: {
            Text(errorMessage ?? "")
        }
        .alert("Local Models", isPresented: Binding(
            get: { statusMessage != nil },
            set: { if !$0 { statusMessage = nil } }
        )) {
            Button("OK", role: .cancel) { statusMessage = nil }
        } message: {
            Text(statusMessage ?? "")
        }
    }

    @MainActor
    private func prepareVault() async {
        do {
            let store = try LocalModelVault()
            vault = store
            models = try await store.listModels()
        } catch {
            errorMessage = "Could not open local model storage: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func importModel(from url: URL) async {
        guard let vault, !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let manifest = try await vault.importGGUF(
                from: url,
                licenseIdentifier: licenseIdentifier
            )
            models = try await vault.listModels()
            licenseIdentifier = ""
            statusMessage = "Imported \(manifest.fileName). Its SHA-256 fingerprint was calculated locally."
        } catch {
            errorMessage = "Could not import this model: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func inspectModel(_ model: LocalModelManifest) async {
        guard let vault, !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let verifiedURL = try await vault.modelFileURL(for: model)
            let inspection = try await Task.detached(priority: .utility) {
                try GGUFInspector.inspect(fileURL: verifiedURL)
            }.value
            if let llama = inspection.llama {
                modelDetails[model.modelId] = "Llama · \(llama.layerCount) layers · \(llama.vocabularySize) tokens · \(llama.contextLength) context"
            } else {
                modelDetails[model.modelId] = "\(inspection.architecture) · \(inspection.tensors.count) tensors"
            }
        } catch {
            errorMessage = "Could not verify or inspect this model: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func deleteModel(_ model: LocalModelManifest) async {
        guard let vault, !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await vault.removeModel(model)
            models = try await vault.listModels()
            statusMessage = "The app's local model copy was deleted."
        } catch {
            errorMessage = "Could not delete this model: \(error.localizedDescription)"
        }
    }
}
