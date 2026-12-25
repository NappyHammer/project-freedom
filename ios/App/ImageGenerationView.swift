import SwiftUI
import UIKit
import FreedomCore

struct ImageGenerationView: View {
    @State private var currentSession: FirebaseAuthSession?
    private let firebaseClient: FirebaseAuthenticationClient?
    private let apiClient: FreedomAPIClient?

    @State private var prompt = ""
    @State private var generatedImage: UIImage?
    @State private var modelName: String?
    @State private var statusMessage: String?
    @State private var isGenerating = false

    init(authSession: FirebaseAuthSession?, firebaseClient: FirebaseAuthenticationClient?, apiClient: FreedomAPIClient?) {
        _currentSession = State(initialValue: authSession)
        self.firebaseClient = firebaseClient
        self.apiClient = apiClient
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Create an image") {
                    TextEditor(text: $prompt)
                        .frame(minHeight: 110)
                        .accessibilityLabel("Image description")
                    Text("\(prompt.utf16.count) / 1,500 characters")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Button {
                        Task { await generate() }
                    } label: {
                        Label("Generate image", systemImage: "sparkles")
                    }
                    .disabled(isGenerating || prompt.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count < 3 ||
                              prompt.utf16.count > 1_500)
                }

                if let generatedImage {
                    Section("Generated image") {
                        Image(uiImage: generatedImage)
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: .infinity)
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                        if let modelName {
                            Text("Model: " + modelName)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                if isGenerating {
                    Section { ProgressView("Generating…") }
                }
                if let statusMessage {
                    Section("Status") {
                        Text(statusMessage).font(.footnote).textSelection(.enabled)
                    }
                }
            }
            .navigationTitle("Image Studio")
        }
    }

    @MainActor
    private func freshToken() async throws -> String {
        guard let currentSession else { throw FirebaseAuthenticationError.noStoredSession }
        if currentSession.expiresAt.timeIntervalSinceNow > 300 { return currentSession.idToken }
        guard let firebaseClient else { throw FirebaseAuthenticationError.invalidConfiguration }
        let refreshed = try await firebaseClient.refreshIDToken()
        currentSession = refreshed
        return refreshed.idToken
    }

    @MainActor
    private func generate() async {
        guard let apiClient else {
            statusMessage = "Freedom API configuration is missing."
            return
        }
        isGenerating = true
        statusMessage = nil
        defer { isGenerating = false }
        do {
            let result = try await apiClient.generateImage(prompt: prompt, firebaseIDToken: try await freshToken())
            guard let encoded = result.dataUri.split(separator: ",", maxSplits: 1).last,
                  let data = Data(base64Encoded: String(encoded)),
                  let image = UIImage(data: data) else {
                throw FreedomAPIError.invalidResponse
            }
            generatedImage = image
            modelName = result.model
            statusMessage = "Image generated successfully."
        } catch {
            statusMessage = "Image generation failed: " + error.localizedDescription
        }
    }
}
