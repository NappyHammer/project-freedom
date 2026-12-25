import SwiftUI
import FreedomCore

struct MemohConnectionsView: View {
    @State private var currentSession: FirebaseAuthSession?
    private let firebaseClient: FirebaseAuthenticationClient?
    private let apiClient: FreedomAPIClient?

    @State private var username = ""
    @State private var password = ""
    @State private var session: MemohSessionStatus?
    @State private var bots: [MemohBot] = []
    @State private var selectedBotID = ""
    @State private var connectors: [MemohConnector] = []
    @State private var reauthorizationURL: URL?
    @State private var statusMessage: String?
    @State private var isWorking = false
    @State private var isConfirmingDisconnect = false
    @State private var connectorToRemove: MemohConnector?

    init(authSession: FirebaseAuthSession?, firebaseClient: FirebaseAuthenticationClient?, apiClient: FreedomAPIClient?) {
        _currentSession = State(initialValue: authSession)
        self.firebaseClient = firebaseClient
        self.apiClient = apiClient
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Memoh account") {
                    if session?.connected == true {
                        Label("Connected securely", systemImage: "lock.shield")
                            .foregroundStyle(.green)
                        if let connectedAt = session?.connectedAt {
                            LabeledContent("Connected", value: connectedAt)
                        }
                        Button("Refresh agents and connectors") {
                            Task { await loadBots() }
                        }
                        .disabled(isWorking)
                        Button("Disconnect Memoh account", role: .destructive) {
                            isConfirmingDisconnect = true
                        }
                        .disabled(isWorking)
                    } else {
                        Text("Connect your Memoh account. Your password is sent to your configured Freedom server over HTTPS; the server forwards it to Memoh and stores only an encrypted session token.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        TextField("Memoh username", text: $username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        SecureField("Memoh password", text: $password)
                        Button("Connect Memoh") {
                            Task { await connect() }
                        }
                        .disabled(isWorking || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
                    }
                }

                if session?.connected == true {
                    Section("Agent") {
                        if bots.isEmpty {
                            Text("No agents are available yet. Refresh to try again.")
                                .foregroundStyle(.secondary)
                        } else {
                            Picker("Memoh agent", selection: $selectedBotID) {
                                ForEach(bots) { bot in
                                    Text(bot.name).tag(bot.id)
                                }
                            }
                            .onChange(of: selectedBotID) { _, next in
                                guard !next.isEmpty else { return }
                                Task { await loadConnectors(for: next) }
                            }
                        }
                    }

                    Section("Connected services") {
                        if connectors.isEmpty {
                            Text("No connected services were returned for this agent.")
                                .foregroundStyle(.secondary)
                        }
                        ForEach(connectors) { connector in
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Text(connector.displayName).font(.headline)
                                    Spacer()
                                    Text(connector.enabled ? "Enabled" : "Disabled")
                                        .font(.caption)
                                        .foregroundStyle(connector.enabled ? .green : .secondary)
                                }
                                HStack {
                                    Button(connector.enabled ? "Disable" : "Enable") {
                                        Task { await setEnabled(!connector.enabled, connector: connector) }
                                    }
                                    .disabled(isWorking)
                                    Button("Reauthorize") {
                                        Task { await beginReauthorization(connector: connector) }
                                    }
                                    .disabled(isWorking)
                                    Button("Remove", role: .destructive) {
                                        connectorToRemove = connector
                                    }
                                    .disabled(isWorking)
                                }
                                if let reauthorizationURL,
                                   reauthorizationURL.host != nil {
                                    Link("Continue provider authorization", destination: reauthorizationURL)
                                        .font(.subheadline)
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }

                if let statusMessage {
                    Section("Status") {
                        Text(statusMessage)
                            .font(.footnote)
                            .textSelection(.enabled)
                    }
                }

                if isWorking {
                    Section { ProgressView("Working…") }
                }
            }
            .navigationTitle("Memoh")
            .confirmationDialog(
                "Disconnect Memoh?",
                isPresented: $isConfirmingDisconnect,
                titleVisibility: .visible
            ) {
                Button("Disconnect", role: .destructive) {
                    Task { await disconnect() }
                }
                Button("Keep connected", role: .cancel) {}
            } message: {
                Text("This removes the encrypted Memoh session stored by Project Freedom. It does not revoke the upstream Memoh token; that token remains valid until its expiry unless revoked at the Memoh server.")
            }
            .confirmationDialog(
                "Remove connected service?",
                isPresented: Binding(
                    get: { connectorToRemove != nil },
                    set: { if !$0 { connectorToRemove = nil } }
                ),
                titleVisibility: .visible
            ) {
                Button("Remove service", role: .destructive) {
                    guard let connector = connectorToRemove else { return }
                    connectorToRemove = nil
                    Task { await removeConnector(connector) }
                }
                Button("Keep service", role: .cancel) { connectorToRemove = nil }
            } message: {
                Text("This asks Memoh to disconnect the selected service for this agent. It may interrupt workflows that rely on it.")
            }
        }
        .task { await refreshSession() }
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
    private func refreshSession() async {
        guard let apiClient else {
            statusMessage = "Freedom API configuration is missing."
            return
        }
        isWorking = true
        defer { isWorking = false }
        do {
            session = try await apiClient.loadMemohSession(firebaseIDToken: try await freshToken())
            if session?.connected == true { await loadBots() }
        } catch {
            statusMessage = "Could not load Memoh connection status: " + error.localizedDescription
        }
    }

    @MainActor
    private func connect() async {
        guard let apiClient else { statusMessage = "Freedom API configuration is missing."; return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await apiClient.connectMemoh(username: username, password: password, firebaseIDToken: try await freshToken())
            password = ""
            username = ""
            statusMessage = "Memoh connected. Loading agents…"
            session = try await apiClient.loadMemohSession(firebaseIDToken: try await freshToken())
            await loadBots()
        } catch {
            password = ""
            statusMessage = "Memoh connection failed: " + error.localizedDescription
        }
    }

    @MainActor
    private func disconnect() async {
        guard let apiClient else { statusMessage = "Freedom API configuration is missing."; return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await apiClient.disconnectMemoh(firebaseIDToken: try await freshToken())
            session = nil
            bots = []
            connectors = []
            selectedBotID = ""
            reauthorizationURL = nil
            statusMessage = "The encrypted Memoh session was removed from Project Freedom."
        } catch {
            statusMessage = "Memoh disconnect failed: " + error.localizedDescription
        }
    }

    @MainActor
    private func loadBots() async {
        guard let apiClient else { statusMessage = "Freedom API configuration is missing."; return }
        isWorking = true
        defer { isWorking = false }
        do {
            bots = try await apiClient.loadMemohBots(firebaseIDToken: try await freshToken())
            if !bots.contains(where: { $0.id == selectedBotID }) {
                selectedBotID = bots.first?.id ?? ""
            }
            if !selectedBotID.isEmpty { await loadConnectors(for: selectedBotID) }
            statusMessage = "Loaded \(bots.count) Memoh agent(s)."
        } catch {
            statusMessage = "Could not load Memoh agents: " + error.localizedDescription
        }
    }

    @MainActor
    private func loadConnectors(for botID: String) async {
        guard let apiClient else { return }
        do {
            connectors = try await apiClient.loadMemohConnectors(botID: botID, firebaseIDToken: try await freshToken())
            reauthorizationURL = nil
        } catch {
            statusMessage = "Could not load connected services: " + error.localizedDescription
        }
    }

    @MainActor
    private func setEnabled(_ enabled: Bool, connector: MemohConnector) async {
        guard let apiClient, !selectedBotID.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await apiClient.setMemohConnector(botID: selectedBotID, connectionID: connector.connectionId, enabled: enabled, firebaseIDToken: try await freshToken())
            await loadConnectors(for: selectedBotID)
            statusMessage = enabled ? "Connected service enabled." : "Connected service disabled."
        } catch {
            statusMessage = "Could not update connected service: " + error.localizedDescription
        }
    }

    @MainActor
    private func removeConnector(_ connector: MemohConnector) async {
        guard let apiClient, !selectedBotID.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await apiClient.removeMemohConnector(
                botID: selectedBotID,
                connectionID: connector.connectionId,
                firebaseIDToken: try await freshToken()
            )
            await loadConnectors(for: selectedBotID)
            statusMessage = "Connected service removed from this agent."
        } catch {
            statusMessage = "Could not remove connected service: " + error.localizedDescription
        }
    }

    @MainActor
    private func beginReauthorization(connector: MemohConnector) async {
        guard let apiClient, !selectedBotID.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            reauthorizationURL = try await apiClient.reauthorizeMemohConnector(botID: selectedBotID, connectionID: connector.connectionId, firebaseIDToken: try await freshToken())
            statusMessage = reauthorizationURL == nil
                ? "Memoh did not return a valid HTTPS authorization link."
                : "Continue authorization using the provider's secure link."
        } catch {
            statusMessage = "Could not start provider reauthorization: " + error.localizedDescription
        }
    }
}
