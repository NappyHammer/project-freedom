import SwiftUI
import AuthenticationServices
import CryptoKit
import Security
import FreedomCore

@main
struct ProjectFreedomApp: App {
    var body: some Scene {
        WindowGroup { ConversationView() }
    }
}

private struct ConversationView: View {
    @State private var draft = ""
    @State private var messages: [ChatMessage] = []
    @State private var authSession: FirebaseAuthSession?
    @State private var rawNonce = ""
    @State private var isWorking = false
    @State private var errorMessage: String?

    private var firebaseClient: FirebaseAuthenticationClient? {
        guard let key = Bundle.main.object(forInfoDictionaryKey: "FIREBASE_API_KEY") as? String,
              let configuration = try? FirebaseAuthConfiguration(apiKey: key) else { return nil }
        return FirebaseAuthenticationClient(configuration: configuration)
    }

    private var freedomClient: FreedomAPIClient? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "FREEDOM_API_BASE_URL") as? String,
              let url = URL(string: value),
              let configuration = try? FreedomAPIConfiguration(baseURL: url) else { return nil }
        return FreedomAPIClient(configuration: configuration)
    }

    var body: some View {
        NavigationStack {
            Group {
                if authSession == nil {
                    signInView
                } else {
                    TabView {
                        conversation
                            .tabItem { Label("Chat", systemImage: "bubble.left.and.bubble.right") }
                        TasksView(authSession: authSession, firebaseClient: firebaseClient, apiClient: freedomClient)
                            .tabItem { Label("Tasks", systemImage: "checklist") }
                    }
                }
            }
            .navigationTitle("Project Freedom")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if authSession != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Sign Out", action: signOut)
                    }
                }
            }
        }
        .task { await restoreSession() }
        .alert("Project Freedom", isPresented: Binding(
            get: { errorMessage != nil },
            set: { if !$0 { errorMessage = nil } }
        )) {
            Button("OK", role: .cancel) { errorMessage = nil }
        } message: { Text(errorMessage ?? "") }
    }

    private var signInView: some View {
        VStack(spacing: 20) {
            Image(systemName: "sparkles").font(.system(size: 48)).foregroundStyle(.tint)
            Text("Your personal AI assistant").font(.title2.bold())
            Text("Sign in securely with your Apple Account to continue.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            SignInWithAppleButton(.signIn) { request in
                guard let nonce = try? Self.makeNonce() else {
                    errorMessage = "Could not create a secure sign-in request. Please try again."
                    return
                }
                rawNonce = nonce
                request.nonce = Self.sha256(nonce)
                request.requestedScopes = [.email, .fullName]
            } onCompletion: { result in
                Task { await completeAppleSignIn(result) }
            }
            .signInWithAppleButtonStyle(.black)
            .frame(height: 52)
            .disabled(isWorking || firebaseClient == nil)
            if firebaseClient == nil {
                Text("Firebase app configuration is missing. Add FIREBASE_API_KEY to the iOS build settings.")
                    .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            if isWorking { ProgressView() }
        }
        .padding(28)
    }

    private var conversation: some View {
        VStack(spacing: 0) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    ForEach(messages) { message in messageBubble(message) }
                }.padding()
            }
            Divider()
            HStack(alignment: .bottom, spacing: 10) {
                TextField("Message Project Freedom", text: $draft, axis: .vertical)
                    .lineLimit(1...5).textFieldStyle(.roundedBorder)
                Button(action: sendMessage) {
                    Image(systemName: "arrow.up.circle.fill").font(.system(size: 30))
                }
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isWorking)
                .accessibilityLabel("Send message")
            }.padding()
        }
    }

    private func messageBubble(_ message: ChatMessage) -> some View {
        HStack {
            if message.role == .assistant {
                bubble(message, color: Color(uiColor: .secondarySystemBackground))
                Spacer(minLength: 36)
            } else {
                Spacer(minLength: 36)
                bubble(message, color: Color.accentColor.opacity(0.16))
            }
        }
    }

    private func bubble(_ message: ChatMessage, color: Color) -> some View {
        Text(message.text).padding(12)
            .background(color, in: RoundedRectangle(cornerRadius: 16))
            .frame(maxWidth: 300, alignment: .leading)
    }

    @MainActor
    private func completeAppleSignIn(_ result: Result<ASAuthorization, Error>) async {
        guard case .success(let authorization) = result,
              let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = credential.identityToken,
              let identityToken = String(data: tokenData, encoding: .utf8),
              !rawNonce.isEmpty, let client = firebaseClient else {
            if case .failure(let error) = result { errorMessage = error.localizedDescription }
            else { errorMessage = "Apple sign-in could not be completed. Check the app configuration." }
            return
        }
        isWorking = true
        defer { isWorking = false }
        do {
            authSession = try await client.signInWithApple(identityToken: identityToken, rawNonce: rawNonce)
            rawNonce = ""
            await loadHistory()
        } catch { errorMessage = error.localizedDescription }
    }

    @MainActor
    private func restoreSession() async {
        guard authSession == nil, let client = firebaseClient else { return }
        do {
            authSession = try await client.refreshIDToken()
            await loadHistory()
        } catch FirebaseAuthenticationError.noStoredSession {
            // First launch or signed out: show the Apple sign-in button.
        } catch {
            try? client.signOut()
        }
    }

    @MainActor
    private func loadHistory() async {
        guard let authSession, let client = freedomClient else {
            errorMessage = "Freedom API configuration is missing. Add FREEDOM_API_BASE_URL to the iOS build settings."
            return
        }
        do {
            let history = try await client.loadHistory(firebaseIDToken: authSession.idToken)
            messages = history.map { ChatMessage(role: $0.role, text: $0.content) }
        } catch { errorMessage = "Could not load conversation history: \(error.localizedDescription)" }
    }

    @MainActor
    private func sendMessage() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        guard freedomClient != nil else {
            errorMessage = "Freedom API configuration is missing. Add FREEDOM_API_BASE_URL to the iOS build settings."
            return
        }
        draft = ""
        messages.append(ChatMessage(role: .user, text: text))
        isWorking = true
        Task {
            defer { isWorking = false }
            do {
                guard let freshSession = try await ensureFreshSession(),
                      let client = freedomClient else { return }
                let response = try await client.sendMessage(text, firebaseIDToken: freshSession.idToken)
                messages.append(ChatMessage(role: .assistant, text: response.reply))
            } catch { errorMessage = "Message could not be sent: \(error.localizedDescription)" }
        }
    }

    @MainActor
    private func ensureFreshSession() async throws -> FirebaseAuthSession? {
        guard let current = authSession, let client = firebaseClient else { return nil }
        if current.expiresAt.timeIntervalSinceNow > 300 { return current }
        let refreshed = try await client.refreshIDToken()
        authSession = refreshed
        return refreshed
    }

    @MainActor
    private func signOut() {
        do { try firebaseClient?.signOut() }
        catch { errorMessage = "Local sign-out failed: \(error.localizedDescription)" }
        authSession = nil
        messages = []
    }

    private static func makeNonce() throws -> String {
        var randomBytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, randomBytes.count, &randomBytes)
        guard status == errSecSuccess else {
            throw FirebaseAuthenticationError.invalidCredentials
        }
        return randomBytes.map { String(format: "%02x", $0) }.joined()
    }

    private static func sha256(_ input: String) -> String {
        SHA256.hash(data: Data(input.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}


private struct TasksView: View {
    @State private var currentSession: FirebaseAuthSession?
    @State private var tasks: [FreedomTask] = []
    @State private var title = ""
    @State private var details = ""
    @State private var isWorking = false
    @State private var errorMessage: String?
    @State private var taskToApprove: FreedomTask?
    @State private var taskToCancel: FreedomTask?

    private let firebaseClient: FirebaseAuthenticationClient?
    private let apiClient: FreedomAPIClient?

    init(authSession: FirebaseAuthSession?, firebaseClient: FirebaseAuthenticationClient?, apiClient: FreedomAPIClient?) {
        _currentSession = State(initialValue: authSession)
        self.firebaseClient = firebaseClient
        self.apiClient = apiClient
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Create a task") {
                    TextField("What should Freedom work on?", text: $title)
                        .textInputAutocapitalization(.sentences)
                    TextEditor(text: $details)
                        .frame(minHeight: 72)
                        .overlay(alignment: .topLeading) {
                            if details.isEmpty {
                                Text("Optional details or constraints")
                                    .foregroundStyle(.tertiary)
                                    .padding(.top, 8)
                                    .padding(.leading, 5)
                                    .allowsHitTesting(false)
                            }
                        }
                    Button(action: createTask) {
                        Label("Add task for approval", systemImage: "plus.circle.fill")
                    }
                    .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isWorking)
                }

                Section {
                    if tasks.isEmpty && !isWorking {
                        ContentUnavailableView("No tasks yet", systemImage: "checklist", description: Text("Add a task above and approve it when you're ready for Freedom to work on it."))
                    }
                    ForEach(tasks) { task in
                        taskRow(task)
                    }
                } header: {
                    HStack {
                        Text("Your tasks")
                        Spacer()
                        Button(action: { Task { await loadTasks() } }) {
                            Image(systemName: "arrow.clockwise")
                        }
                        .accessibilityLabel("Refresh tasks")
                    }
                } footer: {
                    Text("Approving a task starts background AI work. It does not grant blanket permission for external actions; consequential actions still require their own approval.")
                }
            }
            .navigationTitle("Tasks")
            .refreshable { await loadTasks() }
            .overlay {
                if isWorking { ProgressView().padding().background(.regularMaterial, in: Capsule()) }
            }
            .task { await loadTasks() }
            .confirmationDialog(
                "Approve this task?",
                isPresented: Binding(
                    get: { taskToApprove != nil },
                    set: { if !$0 { taskToApprove = nil } }
                ),
                titleVisibility: .visible
            ) {
                Button("Approve & run") {
                    guard let task = taskToApprove else { return }
                    taskToApprove = nil
                    Task { await perform(.approve, for: task) }
                }
                Button("Not now", role: .cancel) { taskToApprove = nil }
            } message: {
                Text(taskToApprove?.title ?? "This will queue the task for background AI work.")
            }
            .confirmationDialog(
                "Cancel this task?",
                isPresented: Binding(
                    get: { taskToCancel != nil },
                    set: { if !$0 { taskToCancel = nil } }
                ),
                titleVisibility: .visible
            ) {
                Button("Cancel task", role: .destructive) {
                    guard let task = taskToCancel else { return }
                    taskToCancel = nil
                    Task { await perform(.cancel, for: task) }
                }
                Button("Keep task", role: .cancel) { taskToCancel = nil }
            } message: {
                Text(taskToCancel?.title ?? "This task will be cancelled.")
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
    }

    private func taskRow(_ task: FreedomTask) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                Text(task.title).font(.headline)
                Spacer()
                Text(task.status.replacingOccurrences(of: "_", with: " ").capitalized)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(statusColor(task.status))
            }
            if !task.details.isEmpty {
                Text(task.details).font(.subheadline).foregroundStyle(.secondary)
            }
            if let output = task.output, !output.isEmpty {
                Text(output).font(.subheadline).textSelection(.enabled)
            }
            if let error = task.lastError, !error.isEmpty {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            HStack {
                if task.status == "awaiting_approval" {
                    Button("Approve & run") { taskToApprove = task }
                        .buttonStyle(.borderedProminent)
                }
                if !["completed", "cancelled"].contains(task.status) {
                    Button("Cancel", role: .destructive) { taskToCancel = task }
                        .buttonStyle(.bordered)
                }
            }
        }
        .padding(.vertical, 5)
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "completed": return .green
        case "failed": return .red
        case "awaiting_approval": return .orange
        case "running": return .blue
        default: return .secondary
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
    private func loadTasks() async {
        guard let apiClient else {
            errorMessage = "Freedom API configuration is missing. Add FREEDOM_API_BASE_URL to the iOS build settings."
            return
        }
        isWorking = true
        defer { isWorking = false }
        do {
            let token = try await freshToken()
            tasks = try await apiClient.loadTasks(firebaseIDToken: token)
        } catch {
            errorMessage = "Could not load tasks: \\(error.localizedDescription)"
        }
    }

    @MainActor
    private func createTask() {
        let taskTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !taskTitle.isEmpty, let apiClient else { return }
        isWorking = true
        Task {
            defer { isWorking = false }
            do {
                let token = try await freshToken()
                _ = try await apiClient.createTask(
                    title: taskTitle,
                    details: details,
                    firebaseIDToken: token,
                    idempotencyKey: UUID().uuidString
                )
                title = ""
                details = ""
                tasks = try await apiClient.loadTasks(firebaseIDToken: try await freshToken())
            } catch {
                errorMessage = "Could not create task: \\(error.localizedDescription)"
            }
        }
    }

    @MainActor
    private func perform(_ action: FreedomTaskAction, for task: FreedomTask) async {
        guard let apiClient else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let token = try await freshToken()
            _ = try await apiClient.performTaskAction(taskID: task.id, action: action, firebaseIDToken: token)
            tasks = try await apiClient.loadTasks(firebaseIDToken: try await freshToken())
        } catch {
            errorMessage = "Task update failed: \\(error.localizedDescription)"
        }
    }
}
