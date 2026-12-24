# Native API contract

The native Swift client targets the existing Cloudflare Worker API. The contract below is taken from `backend/src/worker.js`; it does not assume that a production endpoint is reachable.

## Identity

- The app obtains a Firebase Authentication ID token through the configured Firebase sign-in flow.
- Every protected request sends `Authorization: Bearer <Firebase ID token>`.
- The Worker verifies the token, checks the verified email against `FIREBASE_ALLOWED_EMAILS`, and derives a per-user Durable Object namespace from the Firebase UID.
- The app must never bundle Cloudflare, Workers AI, Memoh, or other provider secrets.
- ID tokens are short-lived. A later authentication milestone must implement refresh-token handling and Keychain storage; this API client intentionally accepts the token at call time and does not persist it.

## Request origin for native clients

Browsers attach an `Origin` header to cross-origin requests, so the PWA always sends one. A native `URLSession` request sends none. The Worker therefore allows a request with no `Origin` header, and rejects any request whose `Origin` is present but does not match `FREEDOM_APP_ORIGIN`.

This does not relax the browser posture:

- Authentication is a bearer ID token in the `Authorization` header, not an ambient cookie, so a request without `Origin` cannot ride an existing browser session.
- A browser page cannot attach `Authorization` to a cross-origin request without a CORS preflight, and the preflight handler requires the exact app origin.
- Requests that do carry a foreign `Origin` are still rejected with `403`, and CORS response headers are only emitted for the configured origin.

Native access applies to Firebase Authentication mode. Cloudflare Access mode relies on the `Cf-Access-Jwt-Assertion` header that the Access proxy injects for a browser session, so it stays browser-only.

## Implemented native client routes

### Chat

`POST /agent/chat`

Request:

```json
{ "message": "Hello" }
```

Response fields:

- `reply`: assistant text
- `model`: selected model identifier
- `sources`: array of `title`, `url`, and optional `snippet`
- `inferenceFailed`: whether model inference failed and a fallback response was returned

The Worker currently returns a complete JSON response, not a streaming response.

### Conversation history

`GET /agent/history`

Response:

```json
{
  "messages": [
    { "role": "user", "content": "Hello" },
    { "role": "assistant", "content": "Hi" }
  ]
}
```

History is limited to the most recent 40 messages in the user's isolated Durable Object.

## Firebase authentication implementation

The native core now includes a Firebase Authentication REST client for email/password sign-in, email-verification checking, refresh-token exchange, and sign-out. The Firebase Web API key is public app configuration, not a provider secret; it must be supplied through the app's build configuration and must never be confused with a server credential.

- The Firebase refresh token is stored through `KeychainFirebaseRefreshTokenStore` using the iOS Keychain with `WhenUnlockedThisDeviceOnly` accessibility.
- Short-lived Firebase ID tokens are returned in memory to the caller and are not written to disk by the native core.
- Refresh exchanges the stored refresh token and saves the rotated refresh token.
- Sign-in rejects accounts whose Firebase email is not verified. The Worker independently enforces its configured email allowlist.
- The authentication client is injectable with a `FirebaseRefreshTokenStore` and `URLSession` for testing.
- On platforms without Apple's Security framework, the Keychain store fails closed with `secureStorageUnavailable`; it does not fall back to plaintext storage.

The SwiftUI shell still needs to be wired to a sign-in screen and the authenticated API client. Before device validation, configure the Firebase Web API key and HTTPS Worker base URL, then verify the Firebase project's enabled sign-in provider and the Worker's `FIREBASE_ALLOWED_EMAILS` setting. No Firebase project configuration or live credentials are assumed by this repository change.

## Remaining native integration gates

1. Implement Firebase sign-in, email-verification handling, token refresh, and Keychain storage.
2. Load history after authentication and map server messages into the SwiftUI conversation.
3. Connect send/retry/loading/error states to `FreedomAPIClient`.
4. Add streaming only after the Worker contract is deliberately extended and tested.
5. Verify the deployed Worker health/auth configuration and test the full flow on a physical iPhone.

Do not infer that the live Worker is correctly configured from a successful local build or repository test.
