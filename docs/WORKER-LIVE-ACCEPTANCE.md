# Live Worker Acceptance Checklist

This checklist is for the final account- and device-dependent acceptance pass. Automated unit and integration tests do not substitute for these checks.

## Preconditions

- [ ] Select exactly one production authentication mode: Firebase ID-token verification with a verified-email allowlist, or Cloudflare Access JWT verification.
- [ ] Configure secrets and allowlists in the Cloudflare dashboard. Never place a Worker shared secret, service credential, or private key in the PWA, repository, browser storage, or logs.
- [ ] Confirm the Durable Object class, SQLite migration, and required AI binding are present in the live Worker configuration.
- [ ] Confirm the deployed Worker `/health` endpoint returns healthy. Record the deployment/run identifier.
- [ ] Use two dedicated test accounts with no real user data. Keep credentials out of screenshots and test notes.

## Authentication and origin controls

- [ ] From the published PWA origin, sign in with an allowlisted verified account and confirm an authenticated request succeeds.
- [ ] Sign in with a non-allowlisted or unverified account and confirm access is denied.
- [ ] Call protected routes without a token, with an expired token, and with a malformed token; each must fail closed.
- [ ] Send a request from an unapproved Origin and confirm the Worker does not return permissive CORS headers or process the request.
- [ ] Send valid and invalid preflight OPTIONS requests and confirm only the configured origin, methods, and headers are allowed.
- [ ] Refresh the page and confirm the session is restored securely; sign out and confirm the stored session is cleared.

## Per-user isolation

- [ ] As account A, create a task and a conversation; confirm A can list/read its task and list/read/delete its own conversation.
- [ ] As account B, attempt to list, read, update, approve, retry, and cancel A's task identifier, and list/read/delete A's conversation identifier. Every cross-user attempt must be denied without revealing record contents.
- [ ] Repeat in the opposite direction (B creates, A probes).
- [ ] Confirm account exports and account-data deletion operate only on the authenticated user's namespace; perform destructive deletion only against the dedicated test accounts.

## Approval, cancellation, and durable execution

- [ ] Submit a task requiring approval. Confirm no protected action runs before explicit approval.
- [ ] Reject the approval and confirm the task cannot execute.
- [ ] Approve once and confirm the digest/lease is bound to the reviewed action and cannot be replayed or consumed twice.
- [ ] Start a long-running task, cancel it, and confirm the lease is invalidated and no later background step mutates state.
- [ ] Start a task that completes in the background; confirm the final result is persisted and appears after the PWA refreshes.
- [ ] Exercise a controlled failure and confirm bounded exponential retry, lease-expiry recovery, manual retry, and terminal failure reporting behave as designed.
- [ ] Confirm audit metadata records the result hash and state transitions without storing credentials or unnecessary personal data.

## iPhone Safari and PWA

- [ ] Install/open the PWA in iPhone Safari and verify sign-in persistence, navigation, task creation, and conversation history.
- [ ] Confirm the app remains usable after reload and that background task results refresh correctly.
- [ ] After caching the shell, runtime, and model assets, test offline startup. Record which features remain unavailable without network.
- [ ] Confirm local photo classification/OCR stays on-device and no photo bytes are uploaded.
- [ ] Confirm file/PDF extraction is bounded and that only content intentionally sent by the user reaches the selected provider.
- [ ] Verify memory pressure, cancellation, and model unload/reload on the actual target iPhone.

## Evidence record

For each check, record: date/time, environment (staging or production), test account label (A/B only), route or screen, expected result, actual result, and a redacted run/log reference. Never include passwords, ID tokens, refresh tokens, API keys, private keys, or personal conversation contents.

## Release gate

Do not mark live acceptance complete until all applicable checks pass on the live Worker and a physical iPhone. Do not enable a paid Cloudflare plan, upload to TestFlight, or publish a new Pages release without separate explicit authorization.
