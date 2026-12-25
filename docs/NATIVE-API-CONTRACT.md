# Native API contract

The native Swift client targets the existing Cloudflare Worker API. The contract below is taken from `backend/src/worker.js`; it does not assume that a production endpoint is reachable.

## Identity

- The native iOS app obtains its Firebase Authentication session through **Sign in with Apple**; the existing PWA retains its separately configured sign-in flow.
- Every protected native request sends `Authorization: Bearer <Firebase ID token>`.
- The Worker verifies the token, checks the verified email against `FIREBASE_ALLOWED_EMAILS`, and derives a per-user Durable Object namespace from the Firebase UID.
- The app must never bundle Cloudflare, Workers AI, Memoh, or other provider secrets.
- The native app stores only the Firebase refresh token in iOS Keychain (`WhenUnlockedThisDeviceOnly`); short-lived ID tokens remain in memory and are refreshed when needed.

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

### Native Memoh agent chat

The native Agent Chat tab uses the same server-side Memoh bridge as the PWA. It does not connect directly to the Memoh host.

- `GET /memoh/bots/{botId}/sessions?types=chat&limit=30` lists chat sessions.
- `POST /memoh/bots/{botId}/sessions` creates a local chat session with a bounded title.
- `GET /memoh/bots/{botId}/messages?session_id={sessionId}&limit=30` loads recent text history.
- `POST /memoh/ws-ticket` issues a 30-second, single-use encrypted ticket bound to the selected bot and the user's encrypted credential version.
- The app opens `wss://{worker}/memoh/bots/{botId}/web/ws` using `freedom-chat-v1` and `freedom-auth.{ticket}` WebSocket subprotocols. The ticket is not placed in the URL.
- The WebSocket handshake sends the configured `FREEDOM_APP_ORIGIN`; it must exactly match the Worker's `FREEDOM_APP_ORIGIN` allowlist value.
- Chat messages, stop requests, and one-time tool approval/rejection responses use the pinned Memoh WebSocket protocol.
- The native UI requires the user to affirm that the selected agent requires approval for every external tool before sending a chat message. It does not grant persistent tool access.

The socket is foreground-only and reconnects by reselecting/refreshing the conversation. The native UI supports bounded text, single-select, and multi-select questions, optional custom answers, required-field validation, and cancellation. Each pending response is bound to the originating run and conversation. Background socket continuity and live Memoh runtime verification remain outstanding.

## Native image generation

The Images tab uses the authenticated `POST /agent/image` Worker route.

Request:
```json
{ "prompt": "A red fox in a snowy forest" }
```

- Prompt length is limited to 3–1,500 UTF-16 code units.
- The Worker applies its per-user image-generation rate limit and validates the generated JPEG data URI.
- The native client checks the response MIME prefix and response-size bound before decoding the image for display.
- This is cloud image generation through the existing Workers AI binding, not on-device generation. It requires the Worker AI binding and available account quota; no billing configuration or paid service is enabled by this client change.

## Conversation history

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

## Native Memoh connection and service management

The native Connectors tab uses the signed-in Firebase ID token to call the same per-user Freedom Worker bridge used by the PWA. It does not connect directly to Memoh from the phone.

- `GET /memoh/session` reads connection status.
- `POST /memoh/session` sends the entered username/password to the configured Freedom Worker over HTTPS. The Worker forwards them only to its operator-configured Memoh HTTPS host, encrypts the returned bearer token with AES-GCM, and stores only the encrypted envelope in the user's Durable Object. The native app clears the password field after the attempt.
- `GET /memoh/bots` lists the user's agents.
- `GET /memoh/bots/{botId}/connectors` lists the selected agent's connected services.
- `PATCH /memoh/bots/{botId}/connectors/{connectionId}` toggles the service's enabled state.
- `POST /memoh/bots/{botId}/connectors/{connectionId}/reauth` requests a provider authorization URL. The app only exposes a returned HTTPS URL for the user to open.
- `DELETE /memoh/session` removes Freedom's encrypted copy. It does not revoke the upstream Memoh JWT; the confirmation screen explains this limitation.

The client validates agent and connection IDs before constructing paths, never stores the Memoh password or provider bearer token, and does not display provider credentials. Live Memoh/Connect-It contract and OAuth tests still require a configured staging server and provider accounts.

## PocketPal local provider

The native app can optionally route chat to a PocketPal Local API server on the same iPhone.

- It discovers the loaded model with `GET /v1/models` and sends non-streaming completions to `POST /v1/chat/completions`.
- The API key is stored in iOS Keychain with device-only accessibility; it is not written to chat history or app preferences.
- The server URL and provider selection are stored as non-secret app preferences.
- HTTP is accepted only for loopback hosts; other hosts require HTTPS. The XcodeGen app configuration enables the ATS local-network exception needed for same-device loopback.
- Selecting PocketPal does not silently fall back to cloud chat if the local server is unavailable. The user must switch providers explicitly.
- The native PocketPal connection still needs physical-iPhone validation with PocketPal running.

## Task queue

The native Tasks tab uses the authenticated Firebase bearer token and the existing per-user Worker routes.

- `GET /tasks` returns `{ "tasks": [...] }`.
- `POST /tasks` accepts `{ "title": "...", "details": "..." }` and an `Idempotency-Key` header. Titles are limited to 200 characters; details to 5,000 characters.
- `POST /tasks/{id}/approve` explicitly approves a task and schedules background AI work.
- `POST /tasks/{id}/cancel` cancels an open task.
- The app asks for confirmation before approval or cancellation. The Tasks tab displays status, output, and errors.
- Task approval does not authorize unrelated consequential actions. The separate action-approval boundary remains in force.

The native client does not expose internal claim, lease, renewal, completion, or failure routes to the user interface; those are executor operations.

## Firebase authentication implementation

The native app uses **Sign in with Apple**. The SwiftUI sign-in button requests an Apple identity token with a SHA-256 nonce; the native core exchanges that token with Firebase Authentication's `accounts:signInWithIdp` endpoint using provider `apple.com`.

- Firebase's short-lived ID token is held in memory and sent as a bearer token to the Worker.
- The Firebase refresh token is stored through `KeychainFirebaseRefreshTokenStore` using the iOS Keychain with `WhenUnlockedThisDeviceOnly` accessibility.
- On launch, the app exchanges the stored refresh token for a fresh ID token. Sign-out deletes the local Keychain refresh token; it does not claim to revoke the Firebase session server-side.
- The Apple sign-in entitlement is declared in `ios/App/ProjectFreedom.entitlements`.
- On platforms without Apple's Security framework, the Keychain store fails closed with `secureStorageUnavailable`; it does not fall back to plaintext storage.
- The Firebase Web API key is public app configuration, not a provider secret. Supply it as the `FIREBASE_API_KEY` build setting; supply the HTTPS Worker origin as `FREEDOM_API_BASE_URL`. Neither value is committed to the repository.

### Required one-time provider setup

1. In Firebase Console, enable **Apple** under Authentication → Sign-in method.
2. In the Apple Developer Program account, enable Sign in with Apple for bundle ID `com.projectfreedom.ios`, create a Services ID and Sign in with Apple private key, and configure the Firebase Apple provider with the Services ID, Team ID, Key ID, and private key. Register Firebase's `https://FIREBASE_PROJECT_ID.firebaseapp.com/__/auth/handler` return URL for the Services ID.
3. In the iOS build configuration, set `FIREBASE_API_KEY` and `FREEDOM_API_BASE_URL`.
4. Ensure the Firebase account's email claim is included in the Worker's `FIREBASE_ALLOWED_EMAILS`. If the user chooses Apple's private email relay, allowlist the relay address associated with that Firebase account.
5. Verify the Firebase project ID in `FIREBASE_PROJECT_ID` matches the project that issues the ID tokens.

The Apple provider configuration and Firebase project settings are external prerequisites; repository CI cannot prove they are configured correctly.

## Remaining native integration gates

1. Verify the Apple provider configuration and allowed email against the actual Firebase project.
2. Obtain a successful macOS unsigned simulator build and validate the Apple sign-in UI.
3. Test sign-in, refresh, chat, history, and sign-out against the deployed Worker on a physical iPhone.
4. Add streaming only after the Worker contract is deliberately extended and tested.

Do not infer that the live Worker is correctly configured from a successful local build or repository test.
