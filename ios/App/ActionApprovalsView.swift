import SwiftUI
import FreedomCore

struct ActionApprovalsView: View {
    @State private var currentSession: FirebaseAuthSession?
    @State private var actions: [FreedomAction] = []
    @State private var isWorking = false
    @State private var errorMessage: String?
    @State private var actionToApprove: FreedomAction?
    @State private var actionToCancel: FreedomAction?

    private let firebaseClient: FirebaseAuthenticationClient?
    private let apiClient: FreedomAPIClient?

    init(authSession: FirebaseAuthSession?, firebaseClient: FirebaseAuthenticationClient?, apiClient: FreedomAPIClient?) {
        _currentSession = State(initialValue: authSession)
        self.firebaseClient = firebaseClient
        self.apiClient = apiClient
    }

    var body: some View {
        List {
            capabilityNotice
            actionQueueSection
        }
        .navigationTitle("Approvals")
        .refreshable { await loadActions() }
        .overlay(alignment: .center) {
            ProgressView()
                .padding()
                .background(.regularMaterial, in: Capsule())
                .opacity(isWorking ? 1 : 0)
        }
        .task {
            await loadActions()
            await monitorActions()
        }
        .confirmationDialog("Approve this exact read-only action?", isPresented: Binding(
            get: { actionToApprove != nil },
            set: { if !$0 { actionToApprove = nil } }
        ), titleVisibility: .visible) {
            Button("Approve & run", action: approveSelectedAction)
            Button("Not now", role: .cancel) { actionToApprove = nil }
        } message: {
            Text(actionToApprove.map(approvalDescription) ?? "")
        }
        .confirmationDialog("Cancel this action?", isPresented: Binding(
            get: { actionToCancel != nil },
            set: { if !$0 { actionToCancel = nil } }
        ), titleVisibility: .visible) {
            Button("Cancel action", role: .destructive, action: cancelSelectedAction)
            Button("Keep action", role: .cancel) { actionToCancel = nil }
        } message: {
            Text(actionToCancel.map(approvalDescription) ?? "")
        }
        .alert("Project Freedom", isPresented: Binding(
            get: { errorMessage != nil },
            set: { if !$0 { errorMessage = nil } }
        )) {
            Button("OK", role: .cancel) { errorMessage = nil }
        } message: {
            Text(errorMessage ?? "")
        }
    }

    private var capabilityNotice: some View {
        Section {
            Text("Review exact proposed actions. Only public web search and webpage reading are currently executable. Other tools remain blocked until their provider adapters are implemented.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private var actionQueueSection: some View {
        Section {
            actionQueueContent
        } header: {
            actionQueueHeader
        } footer: {
            Text("Approval is single-use and expires. Approving a read-only web action does not authorize sending messages, changing files, purchases, payments, or account changes.")
        }
    }

    @ViewBuilder
    private var actionQueueContent: some View {
        if actions.isEmpty && !isWorking {
            emptyActionsPlaceholder
        }
        ForEach(actions) { action in
            actionRow(action)
        }
    }

    private var actionQueueHeader: some View {
        HStack {
            Text("Review queue")
            Spacer()
            Button {
                Task { await loadActions() }
            } label: {
                Image(systemName: "arrow.clockwise")
            }
            .accessibilityLabel("Refresh action approvals")
        }
    }

    private func approveSelectedAction() {
        guard let action = actionToApprove else { return }
        actionToApprove = nil
        Task { await perform(.approve, for: action) }
    }

    private func cancelSelectedAction() {
        guard let action = actionToCancel else { return }
        actionToCancel = nil
        Task { await perform(.cancel, for: action) }
    }

    private func isSupportedReadOnly(_ action: FreedomAction) -> Bool {
        action.risk == "read_only" && ["web.search", "web.open"].contains(action.tool)
    }

    private func approvalDescription(_ action: FreedomAction) -> String {
        let parameterLines = action.parameters.keys.sorted().map { key in
            key + ": " + String(describing: action.parameters[key]!)
        }.joined(separator: "; ")
        return "Tool: " + action.tool + "; Target: " + action.target +
            "; Parameters: " + parameterLines + "; Expires: " + action.expiresAt
    }

    private var emptyActionsPlaceholder: some View {
        VStack(spacing: 8) {
            Image(systemName: "checkmark.shield")
                .font(.largeTitle)
                .foregroundStyle(.secondary)
            Text("No proposed actions")
                .font(.headline)
            Text("Actions proposed by the assistant will appear here for review.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding()
    }

    private func actionRow(_ action: FreedomAction) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                Text(action.tool).font(.headline)
                Spacer()
                Text(action.status.replacingOccurrences(of: "_", with: " ").capitalized)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(action.status == "completed" ? Color.green : Color.secondary)
            }
            Text(action.target).font(.subheadline).foregroundStyle(.secondary).textSelection(.enabled)
            Text("Risk: " + action.risk.replacingOccurrences(of: "_", with: " ") + " · Expires: " + action.expiresAt)
                .font(.caption).foregroundStyle(.secondary)
            if let output = action.output, !output.isEmpty {
                Text(output).font(.subheadline).textSelection(.enabled)
            }
            if let error = action.lastError, !error.isEmpty {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            HStack {
                if action.status == "awaiting_approval" && isSupportedReadOnly(action) {
                    Button("Review & approve") { actionToApprove = action }
                        .buttonStyle(.borderedProminent)
                } else if action.status == "awaiting_approval" {
                    Label("Execution adapter unavailable", systemImage: "lock.fill")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if ["awaiting_approval", "approved_waiting_for_executor"].contains(action.status) {
                    Button("Cancel", role: .destructive) { actionToCancel = action }
                        .buttonStyle(.bordered)
                }
            }
        }
        .padding(.vertical, 5)
    }

    @MainActor
    private func freshToken() async throws -> String {
        guard let session = currentSession else { throw FirebaseAuthenticationError.noStoredSession }
        if session.expiresAt.timeIntervalSinceNow > 300 { return session.idToken }
        guard let firebaseClient else { throw FirebaseAuthenticationError.invalidConfiguration }
        let refreshed = try await firebaseClient.refreshIDToken()
        currentSession = refreshed
        return refreshed.idToken
    }

    @MainActor
    private func monitorActions() async {
        while !Task.isCancelled {
            do { try await Task.sleep(nanoseconds: 5_000_000_000) }
            catch { return }
            guard !isWorking, actions.contains(where: {
                ["approved_waiting_for_executor", "executing"].contains($0.status)
            }) else { continue }
            await loadActions()
        }
    }

    @MainActor
    private func loadActions() async {
        guard let apiClient else {
            errorMessage = "Freedom API configuration is missing."
            return
        }
        isWorking = true
        defer { isWorking = false }
        do {
            let token = try await freshToken()
            actions = try await apiClient.loadActions(firebaseIDToken: token)
        } catch {
            errorMessage = "Could not load action proposals: " + error.localizedDescription
        }
    }

    @MainActor
    private func perform(_ operation: FreedomActionOperation, for action: FreedomAction) async {
        guard let apiClient else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let token = try await freshToken()
            _ = try await apiClient.performAction(actionID: action.id, operation: operation,
                explicitConfirmation: false, firebaseIDToken: token)
            let refreshedToken = try await freshToken()
            actions = try await apiClient.loadActions(firebaseIDToken: refreshedToken)
        } catch {
            errorMessage = "Action update failed: " + error.localizedDescription
        }
    }
}
