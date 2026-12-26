import XCTest
@testable import FreedomCore

final class FreedomLlamaChatTemplateTests: XCTestCase {
    private let messages = [
        ChatMessage(role: .user, text: "Hello"),
        ChatMessage(role: .assistant, text: "Hi there."),
        ChatMessage(role: .user, text: "What can you do?")
    ]

    func testRendersLlama3HeaderAndEndOfTurnTokens() {
        let prompt = FreedomLlamaChatTemplate.render(
            messages: messages,
            systemPrompt: "Be helpful.",
            template: "{% generation %}<|start_header_id|><|eot_id|>"
        )
        XCTAssertTrue(prompt.hasPrefix("<|begin_of_text|>"))
        XCTAssertTrue(prompt.contains("<|start_header_id|>system<|end_header_id|>"))
        XCTAssertTrue(prompt.contains("Hello<|eot_id|>"))
        XCTAssertTrue(prompt.hasSuffix("<|start_header_id|>assistant<|end_header_id|>\n\n"))
    }

    func testRendersChatMLMessagesAndOpenAssistantTurn() {
        let prompt = FreedomLlamaChatTemplate.render(
            messages: messages,
            systemPrompt: "Be helpful.",
            template: "<|im_start|>{{ role }}<|im_end|>"
        )
        XCTAssertTrue(prompt.hasPrefix("<|im_start|>system\n"))
        XCTAssertTrue(prompt.contains("<|im_start|>user\nHello<|im_end|>"))
        XCTAssertTrue(prompt.hasSuffix("<|im_start|>assistant\n"))
    }

    func testRendersGemmaTurns() {
        let prompt = FreedomLlamaChatTemplate.render(
            messages: messages,
            systemPrompt: "Be helpful.",
            template: "<start_of_turn>user<end_of_turn>"
        )
        XCTAssertTrue(prompt.contains("<start_of_turn>user\nBe helpful.\n\nHello<end_of_turn>"))
        XCTAssertTrue(prompt.contains("<start_of_turn>model\nHi there.<end_of_turn>"))
        XCTAssertTrue(prompt.hasSuffix("<start_of_turn>model\n"))
    }

    func testRendersMistralInstructionTurns() {
        let prompt = FreedomLlamaChatTemplate.render(
            messages: messages,
            systemPrompt: "Be helpful.",
            template: "[INST] {{ content }} [/INST]"
        )
        XCTAssertTrue(prompt.hasPrefix("[INST] Be helpful.\n\nHello [/INST]"))
        XCTAssertTrue(prompt.contains(" Hi there. </s>"))
        XCTAssertTrue(prompt.contains("Hi there. </s>[INST] What can you do? [/INST]"))
        XCTAssertTrue(prompt.contains("[INST] What can you do? [/INST]"))
    }

    func testProvidesTemplateSpecificEndOfTurnStopSpellings() {
        XCTAssertEqual(
            FreedomLlamaChatTemplate.stopTokenSpellings(template: "<|start_header_id|><|eot_id|>"),
            ["<|eot_id|>"]
        )
        XCTAssertEqual(
            FreedomLlamaChatTemplate.stopTokenSpellings(template: "<|im_start|><|im_end|>"),
            ["<|im_end|>"]
        )
        XCTAssertEqual(
            FreedomLlamaChatTemplate.stopTokenSpellings(template: "<start_of_turn><end_of_turn>"),
            ["<end_of_turn>"]
        )
        XCTAssertEqual(
            FreedomLlamaChatTemplate.stopTokenSpellings(template: "[INST][/INST]"),
            ["</s>"]
        )
        XCTAssertEqual(
            FreedomLlamaChatTemplate.stopTokenSpellings(template: "{{ custom_template }}"),
            []
        )
    }

    func testUnknownTemplateUsesSafeRoleLabelledFallback() {
        let prompt = FreedomLlamaChatTemplate.render(
            messages: messages,
            systemPrompt: "Be helpful.",
            template: "{{ unknown_jinja_function() }}"
        )
        XCTAssertTrue(prompt.hasPrefix("Be helpful.\n\nUser: Hello"))
        XCTAssertTrue(prompt.contains("Assistant: Hi there."))
        XCTAssertTrue(prompt.hasSuffix("Assistant:"))
    }
}
