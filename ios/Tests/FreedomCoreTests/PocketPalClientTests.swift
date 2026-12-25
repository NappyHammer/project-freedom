import XCTest
@testable import FreedomCore

final class PocketPalClientTests: XCTestCase {
    func testAcceptsLoopbackHTTPAndHTTPSButRejectsInsecureRemoteHosts() throws {
        let loopback = try XCTUnwrap(URL(string: "http://127.0.0.1:8080/"))
        let secure = try XCTUnwrap(URL(string: "https://pocketpal.example/api/"))
        XCTAssertEqual(try PocketPalConfiguration(baseURL: loopback).baseURL.absoluteString, "http://127.0.0.1:8080")
        XCTAssertEqual(try PocketPalConfiguration(baseURL: secure).baseURL.absoluteString, "https://pocketpal.example/api")
        XCTAssertThrowsError(try PocketPalConfiguration(baseURL: XCTUnwrap(URL(string: "http://192.168.1.20:8080"))))
    }

    func testRejectsPocketPalURLsContainingCredentialsOrQueryData() throws {
        XCTAssertThrowsError(try PocketPalConfiguration(baseURL: XCTUnwrap(URL(string: "https://user:secret@pocketpal.example"))))
        XCTAssertThrowsError(try PocketPalConfiguration(baseURL: XCTUnwrap(URL(string: "https://pocketpal.example/?token=secret"))))
    }

    func testModelsRequestUsesOpenAICompatiblePathAndBearerKey() throws {
        let configuration = try PocketPalConfiguration(baseURL: XCTUnwrap(URL(string: "http://localhost:8080/api")))
        let client = PocketPalClient(configuration: configuration)
        let request = try client.makeModelsRequest(apiKey: "local-key")

        XCTAssertEqual(request.url?.absoluteString, "http://localhost:8080/api/v1/models")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer local-key")
        XCTAssertEqual(request.timeoutInterval, 180)
        XCTAssertEqual(request.httpShouldHandleCookies, false)
    }

    func testCompletionRequestUsesLoadedModelAndNonStreamingContract() throws {
        let configuration = try PocketPalConfiguration(baseURL: XCTUnwrap(URL(string: "http://127.0.0.1:8080")))
        let client = PocketPalClient(configuration: configuration)
        let request = try client.makeCompletionRequest(
            messages: [PocketPalChatMessage(role: "user", content: "Hello")],
            model: "loaded-model",
            apiKey: "local-key"
        )

        XCTAssertEqual(request.url?.absoluteString, "http://127.0.0.1:8080/v1/chat/completions")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer local-key")
        XCTAssertEqual(request.httpShouldHandleCookies, false)
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(object["model"] as? String, "loaded-model")
        XCTAssertEqual(object["stream"] as? Bool, false)
        XCTAssertEqual(object["max_tokens"] as? Int, 450)
        let messages = try XCTUnwrap(object["messages"] as? [[String: String]])
        XCTAssertEqual(messages, [["role": "user", "content": "Hello"]])
    }

    func testCompletionRequestEncodesOpenAICompatibleImageAndTextParts() throws {
        let configuration = try PocketPalConfiguration(baseURL: XCTUnwrap(URL(string: "http://127.0.0.1:8080")))
        let client = PocketPalClient(configuration: configuration)
        let message = PocketPalChatMessage(role: "user", parts: [
            PocketPalContentPart(text: "Describe this photo."),
            PocketPalContentPart(imageDataURI: "data:image/jpeg;base64,ZmFrZQ==")
        ])
        let request = try client.makeCompletionRequest(messages: [message], model: "vision-model")
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let messages = try XCTUnwrap(object["messages"] as? [[String: Any]])
        let content = try XCTUnwrap(messages.first?["content"] as? [[String: Any]])
        XCTAssertEqual(content.count, 2)
        XCTAssertEqual(content[0]["type"] as? String, "text")
        XCTAssertEqual(content[0]["text"] as? String, "Describe this photo.")
        XCTAssertEqual(content[1]["type"] as? String, "image_url")
        let imageURL = try XCTUnwrap(content[1]["image_url"] as? [String: String])
        XCTAssertEqual(imageURL["url"], "data:image/jpeg;base64,ZmFrZQ==")
    }

    func testCompletionRequestRejectsInvalidMessagesAndAPIKeys() throws {
        let configuration = try PocketPalConfiguration(baseURL: XCTUnwrap(URL(string: "https://pocketpal.example")))
        let client = PocketPalClient(configuration: configuration)
        XCTAssertThrowsError(try client.makeCompletionRequest(messages: [], model: "model"))
        XCTAssertThrowsError(try client.makeCompletionRequest(messages: [PocketPalChatMessage(role: "tool", content: "x")], model: "model"))
        XCTAssertThrowsError(try client.makeCompletionRequest(messages: [PocketPalChatMessage(role: "user", content: "x")], model: "model", apiKey: "bad key"))
        XCTAssertThrowsError(try client.makeModelsRequest(apiKey: "bad\nkey"))
    }

    func testPocketPalKeychainStoreFailsClosedWithoutSecurityFramework() throws {
        #if !canImport(Security)
        let store = KeychainPocketPalAPIKeyStore()
        XCTAssertThrowsError(try store.save("local-key")) { XCTAssertEqual($0 as? PocketPalError, .secureStorageUnavailable) }
        XCTAssertThrowsError(try store.load()) { XCTAssertEqual($0 as? PocketPalError, .secureStorageUnavailable) }
        XCTAssertThrowsError(try store.delete()) { XCTAssertEqual($0 as? PocketPalError, .secureStorageUnavailable) }
        #endif
    }

    func testPhotoVisionRequiresSameDevicePocketPalEndpoint() {
        XCTAssertTrue(PocketPalError.imageEndpointMustBeLocal.localizedDescription.contains("same iPhone"))
    }

    func testPocketPalErrorsExplainConfigurationAndServerFailures() {
        XCTAssertTrue(PocketPalError.noModelLoaded.localizedDescription.contains("no model is loaded"))
        XCTAssertTrue(PocketPalError.httpStatus(401, message: nil).localizedDescription.contains("API key"))
        XCTAssertTrue(PocketPalError.httpStatus(403, message: nil).localizedDescription.contains("Local API server"))
    }
}
