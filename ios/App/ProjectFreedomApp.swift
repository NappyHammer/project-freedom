import SwiftUI
import FreedomCore

@main
struct ProjectFreedomApp: App {
    var body: some Scene {
        WindowGroup {
            ConversationView()
        }
    }
}

private struct ConversationView: View {
    @State private var draft = ""
    @State private var messages: [ChatMessage] = [
        ChatMessage(
            role: .assistant,
            text: "Project Freedom's native iPhone foundation is ready. The secure agent connection is the next integration step."
        )
    ]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        ForEach(messages) { message in
                            messageBubble(message)
                        }
                    }
                    .padding()
                }

                Divider()

                HStack(alignment: .bottom, spacing: 10) {
                    TextField("Message Project Freedom", text: $draft, axis: .vertical)
                        .lineLimit(1...5)
                        .textFieldStyle(.roundedBorder)

                    Button(action: sendMessage) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 30))
                    }
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel("Send message")
                }
                .padding()
            }
            .navigationTitle("Project Freedom")
            .navigationBarTitleDisplayMode(.inline)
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
        Text(message.text)
            .padding(12)
            .background(color, in: RoundedRectangle(cornerRadius: 16))
            .frame(maxWidth: 300, alignment: .leading)
    }

    private func sendMessage() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        messages.append(ChatMessage(role: .user, text: text))
        draft = ""
        // Deliberately no fake assistant response: connect this UI to the
        // authenticated Freedom API after its deployed contract is verified.
    }
}
