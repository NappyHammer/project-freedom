# Native API contract

The native Swift client targets the existing Cloudflare Worker API. The contract below is taken from `backend/src/worker.js`; it does not assume that a production endpoint is reachable.

## Identity

- The app obtains a Firebase Authentication ID token through the configured Firebase sign-in flow.
- Every protected request sends `Authorization: Bearer <Firebase ID token>`.
- The Worker verifies the token, checks the verified email against `FIREBASE_ALLOWED_EMAILS`, and derives a per-user Durable Object namespace from the Firebase UID.
- The app must never bundle Cloudflare, Workers AI, Memoh, or other provider secrets.
- ID tokens are short-lived. A later authentication milestone must implement refresh-token handling and Keychain storage; this API client intentionally accepts the token at call time and does not persist it.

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

## Remaining native integration gates

1. Implement Firebase sign-in, email-verification handling, token refresh, and Keychain storage.
2. Load history after authentication and map server messages into the SwiftUI conversation.
3. Connect send/retry/loading/error states to `FreedomAPIClient`.
4. Add streaming only after the Worker contract is deliberately extended and tested.
5. Verify the deployed Worker health/auth configuration and test the full flow on a physical iPhone.

Do not infer that the live Worker is correctly configured from a successful local build or repository test.
