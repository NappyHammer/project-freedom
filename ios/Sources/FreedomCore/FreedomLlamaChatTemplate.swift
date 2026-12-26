import Foundation

/// Renders common GGUF chat-template families without evaluating model-supplied
/// Jinja or executing template code. Unknown templates use a conservative text fallback.
public enum FreedomLlamaChatTemplate {
    private enum Style {
        case llama3
        case chatML
        case gemma
        case mistral
        case fallback
    }

    public static func render(
        messages: [ChatMessage],
        systemPrompt: String,
        template: String?
    ) -> String {
        let style = detectStyle(template)
        switch style {
        case .llama3:
            return renderLlama3(messages: messages, systemPrompt: systemPrompt)
        case .chatML:
            return renderChatML(messages: messages, systemPrompt: systemPrompt)
        case .gemma:
            return renderGemma(messages: messages, systemPrompt: systemPrompt)
        case .mistral:
            return renderMistral(messages: messages, systemPrompt: systemPrompt)
        case .fallback:
            return renderFallback(messages: messages, systemPrompt: systemPrompt)
        }
    }

    public static func stopTokenSpellings(template: String?) -> [String] {
        switch detectStyle(template) {
        case .llama3: return ["<|eot_id|>"]
        case .chatML: return ["<|im_end|>"]
        case .gemma: return ["<end_of_turn>"]
        case .mistral: return ["</s>"]
        case .fallback: return []
        }
    }

    private static func detectStyle(_ template: String?) -> Style {
        guard let template, !template.isEmpty else { return .fallback }
        if template.contains("<|start_header_id|>") && template.contains("<|eot_id|>") {
            return .llama3
        }
        if template.contains("<|im_start|>") && template.contains("<|im_end|>") {
            return .chatML
        }
        if template.contains("<start_of_turn>") && template.contains("<end_of_turn>") {
            return .gemma
        }
        if template.contains("[INST]") && template.contains("[/INST]") {
            return .mistral
        }
        return .fallback
    }

    private static func renderLlama3(messages: [ChatMessage], systemPrompt: String) -> String {
        var prompt = "<|begin_of_text|>"
        prompt += "<|start_header_id|>system<|end_header_id|>\n\n"
        prompt += systemPrompt + "<|eot_id|>"
        for message in messages {
            let role = message.role == .user ? "user" : "assistant"
            prompt += "<|start_header_id|>\(role)<|end_header_id|>\n\n"
            prompt += message.text + "<|eot_id|>"
        }
        prompt += "<|start_header_id|>assistant<|end_header_id|>\n\n"
        return prompt
    }

    private static func renderChatML(messages: [ChatMessage], systemPrompt: String) -> String {
        var prompt = "<|im_start|>system\n\(systemPrompt)<|im_end|>\n"
        for message in messages {
            let role = message.role == .user ? "user" : "assistant"
            prompt += "<|im_start|>\(role)\n\(message.text)<|im_end|>\n"
        }
        prompt += "<|im_start|>assistant\n"
        return prompt
    }

    private static func renderGemma(messages: [ChatMessage], systemPrompt: String) -> String {
        var prompt = ""
        if let firstUserIndex = messages.firstIndex(where: { $0.role == .user }) {
            let firstUser = messages[firstUserIndex]
            prompt += "<start_of_turn>user\n\(systemPrompt)\n\n\(firstUser.text)<end_of_turn>\n"
            for message in messages.dropFirst(firstUserIndex + 1) {
                let role = message.role == .user ? "user" : "model"
                prompt += "<start_of_turn>\(role)\n\(message.text)<end_of_turn>\n"
            }
        } else {
            prompt += "<start_of_turn>user\n\(systemPrompt)<end_of_turn>\n"
        }
        prompt += "<start_of_turn>model\n"
        return prompt
    }

    private static func renderMistral(messages: [ChatMessage], systemPrompt: String) -> String {
        var prompt = ""
        var isFirstUser = true
        for message in messages {
            if message.role == .user {
                let systemPrefix = isFirstUser ? systemPrompt + "\n\n" : ""
                let turnSeparator = isFirstUser ? "" : " "
                prompt += turnSeparator + "[INST] " + systemPrefix + message.text + " [/INST]"
                isFirstUser = false
            } else {
                prompt += " " + message.text + "</s>"
            }
        }
        if isFirstUser {
            prompt = "[INST] " + systemPrompt + " [/INST]"
        }
        return prompt
    }

    private static func renderFallback(messages: [ChatMessage], systemPrompt: String) -> String {
        var prompt = systemPrompt + "\n\n"
        for message in messages {
            prompt += (message.role == .user ? "User: " : "Assistant: ")
            prompt += message.text + "\n\n"
        }
        prompt += "Assistant:"
        return prompt
    }
}
