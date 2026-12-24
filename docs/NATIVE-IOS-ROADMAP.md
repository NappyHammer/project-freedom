# Native iOS roadmap

## Direction

The native SwiftUI app is the primary long-term iPhone experience. The existing PWA remains available as a fallback and development surface while native capabilities are added incrementally.

## Current foundation

- Swift Package Manager module for platform-independent native domain code.
- SwiftUI conversation shell.
- XcodeGen project specification, so the Xcode project can be generated consistently in CI.
- GitHub Actions jobs for Swift unit tests and an unsigned iOS Simulator build.
- No signing certificates, provisioning profiles, provider credentials, or paid services are required for these checks.

## Security boundaries

- The iOS bundle must contain no provider API keys, Memoh bearer tokens, Cloudflare secrets, or other long-lived service credentials.
- The app should authenticate a user to the Freedom backend and receive only scoped, revocable sessions.
- The backend remains responsible for provider credentials, agent orchestration, authorization, approval policy, and audit events.
- Require HTTPS for production service endpoints. Local HTTP is permitted only in Debug builds for controlled development.
- Do not silently execute consequential actions. Preserve the project's explicit approval policy for sending messages, purchases, destructive file operations, account changes, publishing, and similar side effects.

## Delivery sequence

1. **Native shell and CI** — establish a reproducible SwiftUI app, core package, tests, and unsigned simulator build.
2. **Authenticated API client** — native Sign in with Apple via Firebase Authentication, nonce validation, Keychain refresh-token storage, ID-token refresh, and logout. The UI now loads history, sends messages, and exposes a native task queue with explicit approve/cancel confirmations through the authenticated Worker client when build configuration is supplied.
3. **Conversation and task integration** — chat/history and task creation, review, approval, and cancellation are connected to the Worker. Streaming, offline retry, and reconnect states remain.
4. **Native capabilities** — add share sheet, Shortcuts/App Intents, notifications, and selected device integrations using explicit iOS permissions.
5. **On-device inference** — the native app now has an optional PocketPal OpenAI-compatible local provider with Keychain API-key storage and no silent cloud fallback. Physical-device connectivity, background suspension, and model-memory behavior still require testing.
6. **Device validation and distribution** — test on physical iPhones. Signing, TestFlight, and App Store distribution require account setup and may require paid Apple Developer Program membership.

## Verification status

- The Linux Swift 6.1.2 suite passed all 30 XCTest cases on the latest native foundation run ([run #51676327855](https://github.com/NappyHammer/project-freedom/actions/runs/51676327855)), including Firebase Apple sign-in request construction, PocketPal configuration, Keychain, request contracts, local conversation persistence/clear/bounds, and actionable error-description coverage.
- The current backend/browser regression suite passed 218/218 tests, with Worker bundle and Durable Object configuration validation also passing ([run #51676920349](https://github.com/NappyHammer/project-freedom/actions/runs/51676920349)).
- The Worker now accepts authenticated requests that carry no `Origin` header, which is what a native `URLSession` sends; `backend/src/worker.test.js` covers the native chat and history round trip, the foreign-origin rejection, and the missing-token rejection. See [`NATIVE-API-CONTRACT.md`](NATIVE-API-CONTRACT.md).
- The native UI now presents Sign in with Apple, cloud chat/history, a Tasks tab, and an optional PocketPal local-chat provider in Settings. Local-only PocketPal conversations are persisted on-device with a bounded history file, restored when the user re-enters local mode, and can be explicitly cleared from Settings after a destructive-action confirmation. A local-only entry path allows PocketPal chat and settings without Apple/Firebase sign-in; cloud chat and background tasks remain authenticated-only. Task creation is queued for approval; approving a task explicitly starts background AI work, while consequential external actions remain separately gated. Firebase Console / Apple Developer provider configuration and the `FIREBASE_API_KEY`, `FREEDOM_API_BASE_URL`, and `FIREBASE_ALLOWED_EMAILS` values are external prerequisites; they are not committed to the repository.
- The unsigned simulator build remains unverified: the latest hosted macOS jobs are queued, so the XcodeGen project and SwiftUI target have not yet been compiled by a successful macOS run.

## Current limitations

- Cloud sign-in, chat/history, and task-queue operation still depend on Firebase/Apple provider setup, build settings, and a reachable deployed Worker. Local-only PocketPal mode does not require a Freedom account, Apple Developer membership, or Worker access, but it does require PocketPal to be installed/configured on the same device.
- The Cloudflare Worker deployment and health smoke test passed ([run #51676920298](https://github.com/NappyHammer/project-freedom/actions/runs/51676920298)). Actual Firebase/Apple sign-in from the native app, a real user's authenticated chat/task flow, and the complete native-to-Worker acceptance path remain unverified.
- CI builds are unsigned simulator builds. They do not install an app on a physical iPhone or produce a TestFlight-ready package.
- No Mac is required for the planned GitHub-hosted macOS CI build, but a physical iPhone test and distribution setup remain separate gates.
