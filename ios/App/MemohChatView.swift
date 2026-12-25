import SwiftUI
import FreedomCore

private struct MemohApprovalOption: Identifiable {
    let id: String?
    let name: String
    let kind: String
    var identity: String { id ?? (kind + ":" + name) }
}

private struct MemohPendingApproval: Identifiable {
    let id: String
    let runID: String
    let toolName: String
    let arguments: String
    let options: [MemohApprovalOption]
}

private struct MemohInputOption: Identifiable {
    let id: String
    let label: String
}

private struct MemohInputQuestion: Identifiable {
    let id: String
    let text: String
    let kind: String
    let required: Bool
    let options: [MemohInputOption]
    let placeholder: String
    let allowCustom: Bool
}

private struct MemohPendingUserInput: Identifiable {
    let id: String
    let runID: String
    let sessionID: String
    let questions: [MemohInputQuestion]
}

struct MemohChatView: View {
    @State private var currentSession: FirebaseAuthSession?
    private let firebaseClient: FirebaseAuthenticationClient?
    private let apiClient: FreedomAPIClient?
    private let appOrigin: String

    @State private var bots: [MemohBot] = []
    @State private var sessions: [MemohChatSession] = []
    @State private var selectedBotID = ""
    @State private var selectedSessionID = ""
    @State private var messages: [ChatMessage] = []
    @State private var pendingApprovals: [MemohPendingApproval] = []
    @State private var pendingUserInputs: [MemohPendingUserInput] = []
    @State private var userInputText: [String: String] = [:]
    @State private var userInputSelections: [String: Set<String>] = [:]
    @State private var draft = ""
    @State private var socket: URLSessionWebSocketTask?
    @State private var receiver: Task<Void, Never>?
    @State private var activeRunID = ""
    @State private var isRunActive = false
    @State private var requiresToolApproval = true
    @State private var isWorking = false
    @State private var statusMessage: String?

    init(authSession: FirebaseAuthSession?, firebaseClient: FirebaseAuthenticationClient?, apiClient: FreedomAPIClient?, appOrigin: String) {
        _currentSession = State(initialValue: authSession)
        self.firebaseClient = firebaseClient
        self.apiClient = apiClient
        self.appOrigin = appOrigin
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Form {
                    Section("Agent and conversation") {
                        if bots.isEmpty {
                            Text("Connect Memoh in the Connectors tab, then refresh.")
                                .foregroundStyle(.secondary)
                        } else {
                            Picker("Agent", selection: $selectedBotID) {
                                ForEach(bots) { bot in Text(bot.name).tag(bot.id) }
                            }
                            if !sessions.isEmpty {
                                Picker("Conversation", selection: $selectedSessionID) {
                                    ForEach(sessions) { item in Text(item.displayTitle).tag(item.id) }
                                }
                            }
                            HStack {
                                Button("Load selected agent") { Task { await selectBot(selectedBotID) } }
                                    .disabled(isWorking || selectedBotID.isEmpty)
                                Button("Open conversation") { Task { await selectSession(selectedSessionID) } }
                                    .disabled(isWorking || selectedSessionID.isEmpty)
                                Button("New conversation") { Task { await createSession() } }
                                    .disabled(isWorking || selectedBotID.isEmpty)
                                Spacer()
                                Button("Refresh") { Task { await bootstrap() } }
                                    .disabled(isWorking)
                            }
                        }
                    }
                    Section {
                        Toggle("I confirmed this agent requires approval for every external tool", isOn: $requiresToolApproval)
                        Text("This is a safety attestation, not a server-side setting. Configure the selected agent in Memoh to require approval for every external tool before sending. Freedom does not grant persistent tool permissions.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxHeight: 240)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(messages) { message in
                            HStack {
                                if message.role == .assistant {
                                    Text(message.text)
                                        .padding(12)
                                        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
                                    Spacer(minLength: 24)
                                } else {
                                    Spacer(minLength: 24)
                                    Text(message.text)
                                        .padding(12)
                                        .background(Color.accentColor.opacity(0.15), in: RoundedRectangle(cornerRadius: 14))
                                }
                            }
                        }
                        ForEach(pendingUserInputs) { request in
                            VStack(alignment: .leading, spacing: 12) {
                                Text("Agent needs your input").font(.headline)
                                ForEach(request.questions) { question in
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text(question.text).font(.subheadline.weight(.semibold))
                                        if question.kind == "text" {
                                            TextField(question.placeholder, text: inputTextBinding(request.id, question.id), axis: .vertical)
                                                .textFieldStyle(.roundedBorder)
                                        } else {
                                            ForEach(question.options) { option in
                                                if question.kind == "single_select" {
                                                    Button {
                                                        userInputSelections[inputKey(request.id, question.id)] = [option.id]
                                                    } label: {
                                                        HStack {
                                                            Image(systemName: userInputSelections[inputKey(request.id, question.id), default: []].contains(option.id) ? "largecircle.fill.circle" : "circle")
                                                            Text(option.label)
                                                            Spacer()
                                                        }
                                                    }
                                                    .buttonStyle(.plain)
                                                } else {
                                                    Toggle(option.label, isOn: inputOptionBinding(request.id, question.id, option.id))
                                                }
                                            }
                                            if question.allowCustom {
                                                TextField("Other (optional)", text: inputTextBinding(request.id, question.id + ":custom"))
                                                    .textFieldStyle(.roundedBorder)
                                            }
                                        }
                                    }
                                }
                                HStack {
                                    Button("Submit answers") { Task { await respondToUserInput(request, canceled: false) } }
                                        .disabled(socket?.state != .running)
                                    Button("Cancel request", role: .destructive) { Task { await respondToUserInput(request, canceled: true) } }
                                        .disabled(socket?.state != .running)
                                }
                            }
                            .padding()
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.blue.opacity(0.10), in: RoundedRectangle(cornerRadius: 14))
                        }
                        ForEach(pendingApprovals) { approval in
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Approval requested: " + approval.toolName).font(.headline)
                                Text(approval.arguments).font(.caption).textSelection(.enabled)
                                ForEach(approval.options, id: \.identity) { option in
                                    Button(option.name) {
                                        Task { await respondToApproval(approval, option: option) }
                                    }
                                    .disabled(socket?.state != .running)
                                }
                            }
                            .padding()
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 14))
                        }
                    }
                    .padding()
                }

                if let statusMessage {
                    Text(statusMessage)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal)
                        .padding(.vertical, 6)
                }

                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Message Memoh", text: $draft, axis: .vertical)
                        .lineLimit(1...4)
                        .textFieldStyle(.roundedBorder)
                    Button {
                        Task { await sendMessage() }
                    } label: {
                        Image(systemName: "arrow.up.circle.fill").font(.system(size: 30))
                    }
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                              isWorking || isRunActive || socket?.state != .running || !requiresToolApproval)
                    .accessibilityLabel("Send Memoh message")
                    if isRunActive {
                        Button {
                            Task { await stopRun() }
                        } label: {
                            Image(systemName: "stop.circle.fill").font(.system(size: 28))
                        }
                        .accessibilityLabel("Stop Memoh response")
                    }
                }
                .padding()
            }
            .navigationTitle("Agent Chat")
        }
        .task { await bootstrap() }
        .onDisappear { closeSocket() }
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
    private func bootstrap() async {
        guard let apiClient else { statusMessage = "Freedom API configuration is missing."; return }
        isWorking = true
        defer { isWorking = false }
        do {
            let connection = try await apiClient.loadMemohSession(firebaseIDToken: try await freshToken())
            guard connection.connected else {
                statusMessage = "Connect your Memoh account in the Connectors tab first."
                return
            }
            bots = try await apiClient.loadMemohBots(firebaseIDToken: try await freshToken())
            if !bots.contains(where: { $0.id == selectedBotID }) {
                selectedBotID = bots.first?.id ?? ""
            }
            statusMessage = bots.isEmpty ? "No Memoh agents are available." : "Memoh agents loaded."
        } catch {
            statusMessage = "Could not load Memoh chat: " + error.localizedDescription
        }
    }

    @MainActor
    private func selectBot(_ botID: String) async {
        guard let apiClient else { return }
        closeSocket()
        sessions = []
        selectedSessionID = ""
        messages = []
        isWorking = true
        defer { isWorking = false }
        do {
            sessions = try await apiClient.loadMemohSessions(botID: botID, firebaseIDToken: try await freshToken())
            if let first = sessions.first {
                selectedSessionID = first.id
            } else {
                await createSession()
            }
        } catch {
            statusMessage = "Could not load conversations: " + error.localizedDescription
        }
    }

    @MainActor
    private func createSession() async {
        guard let apiClient, !selectedBotID.isEmpty else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let created = try await apiClient.createMemohSession(botID: selectedBotID, title: "Project Freedom chat", firebaseIDToken: try await freshToken())
            sessions.insert(created, at: 0)
            selectedSessionID = created.id
            messages = []
        } catch {
            statusMessage = "Could not create a Memoh conversation: " + error.localizedDescription
        }
    }

    @MainActor
    private func selectSession(_ sessionID: String) async {
        guard let apiClient, !selectedBotID.isEmpty else { return }
        closeSocket()
        isWorking = true
        defer { isWorking = false }
        do {
            let history = try await apiClient.loadMemohMessages(botID: selectedBotID, sessionID: sessionID, firebaseIDToken: try await freshToken())
            messages = history.map { ChatMessage(role: $0.role, text: $0.content) }
            await connectSocket()
        } catch {
            statusMessage = "Could not load conversation history: " + error.localizedDescription
        }
    }

    @MainActor
    private func connectSocket() async {
        guard let apiClient, !selectedBotID.isEmpty else { return }
        guard !appOrigin.isEmpty else {
            statusMessage = "FREEDOM_APP_ORIGIN is missing from the native build configuration."
            return
        }
        do {
            let ticket = try await apiClient.issueMemohWebSocketTicket(botID: selectedBotID, firebaseIDToken: try await freshToken())
            let request = try apiClient.makeMemohWebSocketRequest(botID: selectedBotID, ticket: ticket, appOrigin: appOrigin)
            let task = URLSession.shared.webSocketTask(with: request)
            socket = task
            task.resume()
            statusMessage = "Connecting securely to Memoh…"
            receiver = Task { await receiveLoop(task) }
        } catch {
            statusMessage = "Could not establish secure Memoh chat: " + error.localizedDescription
        }
    }

    private func receiveLoop(_ task: URLSessionWebSocketTask) async {
        while !Task.isCancelled {
            do {
                let message = try await task.receive()
                guard case .string(let text) = message else { continue }
                await handleSocketMessage(text)
            } catch {
                await MainActor.run {
                    if socket === task {
                        socket = nil
                        isRunActive = false
                        activeRunID = ""
                        statusMessage = "Memoh chat disconnected: " + error.localizedDescription
                    }
                }
                break
            }
        }
    }

    @MainActor
    private func handleSocketMessage(_ text: String) {
        guard let data = text.data(using: .utf8),
              let item = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = item["type"] as? String else { return }
        switch type {
        case "run_accepted":
            activeRunID = item["run_id"] as? String ?? ""
            isRunActive = !activeRunID.isEmpty
            statusMessage = "Memoh is responding…"
        case "runtime_snapshot":
            if let snapshot = item["snapshot"] as? [String: Any],
               let view = snapshot["current_run_view"] as? [String: Any] {
                updateRunView(view)
            }
        case "runtime_delta":
            if let delta = item["delta"] as? [String: Any] {
                if let appends = delta["message_appends"] as? [[String: Any]] {
                    let text = appends.filter { ($0["type"] as? String) == "text" }
                        .compactMap { $0["content"] as? String }.joined()
                    if !text.isEmpty { appendAssistantText(text) }
                }
                if let upserts = delta["message_upserts"] as? [[String: Any]] {
                    collectApprovals(upserts)
                    collectUserInputs(upserts)
                }
                if let view = delta["current_run_view"] as? [String: Any] { updateRunView(view) }
            }
        case "run_rejected", "error":
            let message = item["message"] as? String ?? "Memoh could not process that message."
            messages.append(ChatMessage(role: .assistant, text: message))
            isRunActive = false
            activeRunID = ""
            statusMessage = "Memoh rejected the request."
        case "control_ack":
            statusMessage = (item["applied"] as? Bool == true)
                ? "Memoh acknowledged your response."
                : "Memoh did not apply the response. You may need to reconnect."
        default:
            break
        }
    }

    @MainActor
    private func updateRunView(_ view: [String: Any]) {
        if let runID = view["run_id"] as? String { activeRunID = runID }
        if let currentMessages = view["messages"] as? [[String: Any]] {
            collectApprovals(currentMessages)
            collectUserInputs(currentMessages)
            let text = currentMessages.filter { ($0["type"] as? String) == "text" }
                .compactMap { $0["content"] as? String }.joined(separator: "\n")
            if !text.isEmpty { replaceAssistantText(text) }
        }
        if let status = view["status"] as? String,
           ["completed", "aborted", "errored", "lost"].contains(status) {
            isRunActive = false
            pendingApprovals.removeAll { $0.runID == activeRunID }
            pendingUserInputs = []
            activeRunID = ""
            statusMessage = "Memoh run " + status + "."
        } else if !activeRunID.isEmpty {
            isRunActive = true
        }
    }

    @MainActor
    private func collectApprovals(_ toolMessages: [[String: Any]]) {
        for message in toolMessages where (message["type"] as? String) == "tool" {
            guard let approval = message["approval"] as? [String: Any],
                  (approval["status"] as? String) == "pending",
                  (approval["can_approve"] as? Bool) != false,
                  let approvalID = approval["approval_id"] as? String,
                  !pendingApprovals.contains(where: { $0.id == approvalID }) else { continue }
            let options = (approval["options"] as? [[String: Any]] ?? [])
                .filter { ["allow_once", "reject_once"].contains($0["kind"] as? String ?? "") }
                .map { MemohApprovalOption(id: $0["id"] as? String, name: $0["name"] as? String ?? (($0["kind"] as? String) == "reject_once" ? "Reject once" : "Approve once"), kind: $0["kind"] as? String ?? "allow_once") }
            var usable = options.isEmpty
                ? [MemohApprovalOption(id: nil, name: "Approve once", kind: "allow_once"), MemohApprovalOption(id: nil, name: "Reject once", kind: "reject_once")]
                : options
            if !usable.contains(where: { $0.kind == "reject_once" }) {
                usable.append(MemohApprovalOption(id: nil, name: "Reject once", kind: "reject_once"))
            }
            let arguments = (try? JSONSerialization.data(withJSONObject: message["input"] ?? [:], options: [.prettyPrinted, .sortedKeys]))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "Arguments unavailable"
            pendingApprovals.append(MemohPendingApproval(
                id: approvalID,
                runID: activeRunID,
                toolName: message["name"] as? String ?? "External tool",
                arguments: String(arguments.prefix(3_000)),
                options: usable
            ))
        }
    }

    private func inputKey(_ requestID: String, _ questionID: String) -> String {
        requestID + ":" + questionID
    }

    private func inputTextBinding(_ requestID: String, _ questionID: String) -> Binding<String> {
        let key = inputKey(requestID, questionID)
        return Binding(get: { userInputText[key, default: ""] }, set: { userInputText[key] = String($0.prefix(2_000)) })
    }

    private func inputOptionBinding(_ requestID: String, _ questionID: String, _ optionID: String) -> Binding<Bool> {
        let key = inputKey(requestID, questionID)
        return Binding(
            get: { userInputSelections[key, default: []].contains(optionID) },
            set: { enabled in
                var selected = userInputSelections[key, default: []]
                if enabled { selected.insert(optionID) } else { selected.remove(optionID) }
                userInputSelections[key] = selected
            }
        )
    }

    @MainActor
    private func collectUserInputs(_ toolMessages: [[String: Any]]) {
        for message in toolMessages {
            guard let input = message["user_input"] as? [String: Any],
                  let inputID = input["user_input_id"] as? String,
                  !inputID.isEmpty else { continue }
            let isPending = (input["status"] as? String) == "pending" && (input["can_respond"] as? Bool) != false
            if !isPending {
                pendingUserInputs.removeAll { $0.id == inputID }
                continue
            }
            guard !activeRunID.isEmpty,
                  !pendingUserInputs.contains(where: { $0.id == inputID }) else { continue }
            let rawQuestions = (input["questions"] as? [[String: Any]] ?? []).prefix(12)
            let questions = rawQuestions.compactMap { raw -> MemohInputQuestion? in
                guard let id = raw["id"] as? String,
                      let kind = raw["kind"] as? String,
                      ["single_select", "multi_select", "text"].contains(kind) else { return nil }
                let options = ((raw["options"] as? [[String: Any]]) ?? []).prefix(20).compactMap { option -> MemohInputOption? in
                    guard let optionID = option["id"] as? String, !optionID.isEmpty else { return nil }
                    return MemohInputOption(id: optionID, label: String((option["label"] as? String ?? optionID).prefix(200)))
                }
                if kind != "text" && options.isEmpty { return nil }
                return MemohInputQuestion(
                    id: id,
                    text: String((raw["text"] as? String ?? "Question").prefix(300)),
                    kind: kind,
                    required: raw["required"] as? Bool == true,
                    options: options,
                    placeholder: String((raw["placeholder"] as? String ?? "Your answer").prefix(120)),
                    allowCustom: raw["allow_custom"] as? Bool == true
                )
            }
            guard !questions.isEmpty else { continue }
            pendingUserInputs.append(MemohPendingUserInput(id: inputID, runID: activeRunID, sessionID: selectedSessionID, questions: questions))
        }
    }

    @MainActor
    private func respondToUserInput(_ request: MemohPendingUserInput, canceled: Bool) async {
        guard let socket, socket.state == .running, !request.runID.isEmpty,
              request.sessionID == selectedSessionID else { return }
        var payload: [String: Any] = [
            "type": "user_input_response",
            "run_id": request.runID,
            "session_id": request.sessionID,
            "decision_id": request.id,
            "control_id": UUID().uuidString
        ]
        if canceled {
            payload["canceled"] = true
            payload["reason"] = "Canceled by user in Project Freedom."
        } else {
            var answers: [[String: Any]] = []
            for question in request.questions {
                let key = inputKey(request.id, question.id)
                let text = userInputText[key, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
                let custom = userInputText[key + ":custom", default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
                let selected = Array(userInputSelections[key, default: []]).sorted()
                let hasAnswer = !text.isEmpty || !custom.isEmpty || !selected.isEmpty
                if question.required && !hasAnswer {
                    statusMessage = "Please answer the required question: " + question.text
                    return
                }
                guard hasAnswer else { continue }
                var answer: [String: Any] = ["question_id": question.id]
                if question.kind == "text" {
                    answer["text"] = String(text.prefix(2_000))
                } else {
                    answer["option_ids"] = selected
                    if !custom.isEmpty { answer["custom_text"] = String(custom.prefix(500)) }
                }
                answers.append(answer)
            }
            payload["answers"] = answers
        }
        do {
            let data = try JSONSerialization.data(withJSONObject: payload)
            guard let text = String(data: data, encoding: .utf8) else { return }
            try await socket.send(.string(text))
            pendingUserInputs.removeAll { $0.id == request.id }
            statusMessage = canceled ? "Cancellation sent; waiting for Memoh acknowledgement." : "Answers sent; waiting for Memoh acknowledgement."
        } catch {
            statusMessage = "Your response could not be sent: " + error.localizedDescription
        }
    }

    @MainActor
    private func appendAssistantText(_ text: String) {
        if let last = messages.last, last.role == .assistant {
            messages[messages.count - 1] = ChatMessage(id: last.id, role: .assistant, text: last.text + text, createdAt: last.createdAt)
        } else {
            messages.append(ChatMessage(role: .assistant, text: text))
        }
    }

    @MainActor
    private func replaceAssistantText(_ text: String) {
        if let last = messages.last, last.role == .assistant {
            messages[messages.count - 1] = ChatMessage(id: last.id, role: .assistant, text: text, createdAt: last.createdAt)
        } else {
            messages.append(ChatMessage(role: .assistant, text: text))
        }
    }

    @MainActor
    private func sendMessage() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 12_000, !isRunActive,
              requiresToolApproval, let socket, socket.state == .running,
              let data = try? JSONSerialization.data(withJSONObject: [
                "type": "message", "invocation_id": UUID().uuidString,
                "session_id": selectedSessionID, "text": text
              ]),
              let payload = String(data: data, encoding: .utf8) else {
            statusMessage = "Connect to Memoh and enable the external-tool approval safeguard before sending."
            return
        }
        draft = ""
        messages.append(ChatMessage(role: .user, text: text))
        messages.append(ChatMessage(role: .assistant, text: "Thinking…"))
        isRunActive = true
        do {
            try await socket.send(.string(payload))
        } catch {
            isRunActive = false
            statusMessage = "Message could not be sent: " + error.localizedDescription
        }
    }

    @MainActor
    private func respondToApproval(_ approval: MemohPendingApproval, option: MemohApprovalOption) async {
        guard let socket, socket.state == .running, !approval.runID.isEmpty else { return }
        var payload: [String: Any] = [
            "type": "tool_approval_response",
            "run_id": approval.runID,
            "session_id": selectedSessionID,
            "decision_id": approval.id,
            "control_id": UUID().uuidString,
            "decision": option.kind == "reject_once" ? "reject" : "approve"
        ]
        if let optionID = option.id { payload["option_id"] = optionID }
        do {
            let data = try JSONSerialization.data(withJSONObject: payload)
            guard let text = String(data: data, encoding: .utf8) else { return }
            try await socket.send(.string(text))
            pendingApprovals.removeAll { $0.id == approval.id }
            statusMessage = "Approval response sent; waiting for Memoh confirmation."
        } catch {
            statusMessage = "Approval response could not be sent: " + error.localizedDescription
        }
    }

    @MainActor
    private func stopRun() async {
        guard let socket, socket.state == .running, !activeRunID.isEmpty else { return }
        let payload: [String: String] = [
            "type": "abort", "run_id": activeRunID,
            "session_id": selectedSessionID, "control_id": UUID().uuidString
        ]
        do {
            let data = try JSONSerialization.data(withJSONObject: payload)
            guard let text = String(data: data, encoding: .utf8) else { return }
            try await socket.send(.string(text))
            statusMessage = "Stop requested; waiting for Memoh acknowledgement."
        } catch {
            statusMessage = "Stop request failed: " + error.localizedDescription
        }
    }

    @MainActor
    private func closeSocket() {
        receiver?.cancel()
        receiver = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        isRunActive = false
        activeRunID = ""
        pendingApprovals = []
        pendingUserInputs = []
        userInputText = [:]
        userInputSelections = [:]
    }
}
