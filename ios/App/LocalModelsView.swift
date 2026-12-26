import SwiftUI
import UniformTypeIdentifiers
import FreedomCore

struct LocalModelsView: View {
    @ObservedObject var session: LocalModelSession
    @State private var localPrompt = ""
    @State private var localResponse: String?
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
                .disabled(isWorking ||
                          licenseIdentifier.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } header: {
                Text("Import")
            } footer: {
                Text("The license field is an audit record you provide; Freedom does not automatically determine legal rights from a model file.")
            }

            if let budget = session.memoryBudget {
                Section("Device memory guardrails") {
                    LabeledContent(
                        "Maximum model file",
                        value: ByteCountFormatter.string(fromByteCount: budget.maximumModelBytes, countStyle: .file)
                    )
                    LabeledContent(
                        "Decoded weight budget",
                        value: ByteCountFormatter.string(fromByteCount: Int64(budget.maximumDecodedElements) * 4, countStyle: .memory)
                    )
                    LabeledContent(
                        "KV-cache budget",
                        value: ByteCountFormatter.string(fromByteCount: Int64(budget.maximumKVCacheBytes), countStyle: .memory)
                    )
                    Text("These are conservative app limits based on physical RAM, not a guarantee that every model below the file-size limit will fit.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Section("On-device model files") {
                if session.models.isEmpty {
                    ContentUnavailableView(
                        "No models imported",
                        systemImage: "shippingbox",
                        description: Text("Import a GGUF file to keep a verified local copy on this device.")
                    )
                } else {
                    ForEach(session.models, id: \.modelId) { model in
                        VStack(alignment: .leading, spacing: 6) {
                            let exceedsDeviceBudget = session.memoryBudget.map {
                                model.byteCount > $0.maximumModelBytes
                            } ?? false
                            Text(model.fileName).font(.headline)
                            if exceedsDeviceBudget {
                                Label("Exceeds this device's current model-size limit", systemImage: "exclamationmark.triangle")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                            }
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
                                Button("Inspect") {
                                    Task { await inspectModel(model) }
                                }
                                .font(.caption)
                                .disabled(isWorking)
                                if session.activeModelID == model.modelId {
                                    Button("Unload") {
                                        Task { await unloadModel() }
                                    }
                                    .font(.caption)
                                    .disabled(isWorking)
                                } else {
                                    Button("Load") {
                                        Task { await loadModel(model) }
                                    }
                                    .font(.caption)
                                    .disabled(isWorking || exceedsDeviceBudget)
                                }
                                Spacer()
                                Button("Delete model", role: .destructive) {
                                    pendingDelete = model
                                }
                                .font(.caption)
                            }
                            if session.activeModelID == model.modelId {
                                VStack(alignment: .leading, spacing: 8) {
                                    TextField("Ask this on-device model", text: $localPrompt, axis: .vertical)
                                        .lineLimit(2...4)
                                        .textFieldStyle(.roundedBorder)
                                    Button("Generate locally") {
                                        Task { await generateLocalResponse() }
                                    }
                                    .disabled(isWorking || localPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                    if let localResponse {
                                        Text(localResponse)
                                            .font(.body)
                                            .textSelection(.enabled)
                                    }
                                }
                                .padding(.top, 6)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
            }

            Section {
                Label("Local storage only", systemImage: "lock.shield")
                    .foregroundStyle(.secondary)
                Text("Experimental local inference is available for supported Llama and Mistral GGUF models. Weights are decoded on this iPhone and matrix projections use Metal when available, with a first-party CPU fallback. Unsupported quantization formats and model layouts are rejected; there is no cloud fallback.")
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
            try await session.prepare()
        } catch {
            errorMessage = "Could not open local model storage: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func importModel(from url: URL) async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let manifest = try await session.importModel(
                from: url,
                licenseIdentifier: licenseIdentifier
            )
            licenseIdentifier = ""
            statusMessage = "Imported \(manifest.fileName). Its SHA-256 fingerprint was calculated locally."
        } catch {
            errorMessage = "Could not import this model: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func loadModel(_ model: LocalModelManifest) async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let info = try await session.loadModel(model)
            localResponse = nil
            modelDetails[model.modelId] = "Ready · \(info.tensorCount) tensors · \(info.decodedWeightElements) decoded weights · local inference"
            statusMessage = "Loaded \(model.fileName) for experimental on-device generation."
        } catch {
            errorMessage = "Could not load this model for local inference: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func unloadModel() async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        await session.unloadModel()
        localResponse = nil
        statusMessage = "The local model was unloaded and its inference state released."
    }

    @MainActor
    private func generateLocalResponse() async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            localResponse = try await session.generate(prompt: localPrompt, maximumNewTokens: 96)
        } catch {
            errorMessage = "Local generation failed: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func inspectModel(_ model: LocalModelManifest) async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let inspection = try await session.inspectModel(model)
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
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await session.deleteModel(model)
            if session.activeModelID != model.modelId {
                localResponse = nil
            }
            statusMessage = "The app's local model copy was deleted."
        } catch {
            errorMessage = "Could not delete this model: \(error.localizedDescription)"
        }
    }
}
