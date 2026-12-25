import XCTest
@testable import FreedomCore

final class FirebaseAuthenticationTests: XCTestCase {
    func testAppleSignInRequestUsesAppleTokenAndRawNonce() throws {
        let client = FirebaseAuthenticationClient(
            configuration: try FirebaseAuthConfiguration(apiKey: "firebase-public-key")
        )
        let identityToken = "apple.identity-token"
        let rawNonce = "random-raw-nonce-123"

        let request = try client.makeAppleSignInRequest(
            identityToken: identityToken,
            rawNonce: rawNonce
        )

        XCTAssertEqual(
            request.url?.host,
            "identitytoolkit.googleapis.com"
        )
        XCTAssertEqual(
            request.url?.path,
            "/v1/accounts:signInWithIdp"
        )
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertFalse(request.url?.absoluteString.contains(identityToken) ?? true)

        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(object["requestUri"] as? String, "https://localhost")
        XCTAssertEqual(object["returnSecureToken"] as? Bool, true)
        XCTAssertEqual(object["returnIdpCredential"] as? Bool, true)

        let postBody = try XCTUnwrap(object["postBody"] as? String)
        let parsed = try XCTUnwrap(URLComponents(string: "https://example.invalid/?" + postBody))
        let fields = Dictionary(uniqueKeysWithValues: try XCTUnwrap(parsed.queryItems).map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(fields["providerId"], "apple.com")
        XCTAssertEqual(fields["id_token"], identityToken)
        XCTAssertEqual(fields["nonce"], rawNonce)
    }


    func testOnlyTerminalRefreshErrorsInvalidateStoredSession() {
        for message in ["TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN"] {
            XCTAssertTrue(FirebaseAuthenticationError.httpStatus(400, message: message).invalidatesStoredSession, message)
        }
        let transient: [FirebaseAuthenticationError] = [
            .httpStatus(500, message: nil),
            .httpStatus(429, message: "TOO_MANY_ATTEMPTS_TRY_LATER"),
            .httpStatus(400, message: "API key not valid. Please pass a valid API key."),
            .invalidResponse,
            .secureStorageUnavailable
        ]
        for error in transient {
            XCTAssertFalse(error.invalidatesStoredSession, "\(error)")
        }
    }

    func testAppleSignInRequestRejectsEmptyOrNewlineCredentials() throws {
        let client = FirebaseAuthenticationClient(
            configuration: try FirebaseAuthConfiguration(apiKey: "firebase-public-key")
        )

        XCTAssertThrowsError(try client.makeAppleSignInRequest(identityToken: "", rawNonce: "nonce"))
        XCTAssertThrowsError(try client.makeAppleSignInRequest(identityToken: "token", rawNonce: ""))
        XCTAssertThrowsError(try client.makeAppleSignInRequest(identityToken: "token\nforged", rawNonce: "nonce"))
        XCTAssertThrowsError(try client.makeAppleSignInRequest(identityToken: "token", rawNonce: "nonce\nforged"))
    }
}
