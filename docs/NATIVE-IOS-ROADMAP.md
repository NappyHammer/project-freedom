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

- The Linux Swift 6.1.2 suite passed all 53 XCTest cases on the current native feature branch ([run #51712899177](https://github.com/NappyHammer/project-freedom/actions/runs/51712899177)), including Firebase refresh-session error handling, request contracts, local persistence, and PocketPal configuration.
- The current backend/browser regression suite passed 226/226 tests, and the Cloudflare Worker bundle/Durable Object dry run passed ([run #51712899310](https://github.com/NappyHammer/project-freedom/actions/runs/51712899310)).
- The Worker now accepts authenticated requests that carry no `Origin` header, which is what a native `URLSession` sends; `backend/src/worker.test.js` covers the native chat and history round trip, the foreign-origin rejection, and the missing-token rejection. See [`NATIVE-API-CONTRACT.md`](NATIVE-API-CONTRACT.md).
- The native UI now includes Sign in with Apple, cloud chat/history, tasks, action approvals, image generation, bounded read-only file import, cloud account export/deletion, Memoh connector management, and native Memoh chat. PocketPal local chat remains available without cloud sign-in. Firebase's public Web API key and the deployed Worker HTTPS URL can now be entered in Settings; provider secrets and the Firebase email allowlist remain server-side prerequisites.
- The hosted macOS runner successfully installed XcodeGen, generated the Xcode project, and built the complete unsigned iOS Simulator app ([successful run #51713600620](https://github.com/NappyHammer/project-freedom/actions/runs/51713600620)). The latest commit extracts approval confirmation callbacks into small methods and is being revalidated ([run #51713880367](https://github.com/NappyHammer/project-freedom/actions/runs/51713880367)).

## Current limitations

- Cloud sign-in, chat/history, tasks, images, account controls, and Memoh features still depend on Firebase/Apple provider setup, the server-side Firebase email allowlist, and a reachable deployed Worker/Memoh service. Local-only PocketPal mode does not require a Freedom account, Apple Developer membership, or Worker access, but it does require PocketPal to be installed/configured on the same device.
- The Cloudflare Worker deployment and health smoke test passed ([run #51676920298](https://github.com/NappyHammer/project-freedom/actions/runs/51676920298)). Actual Firebase/Apple sign-in from the native app, a real user's authenticated chat/task flow, and the complete native-to-Worker acceptance path remain unverified.
- CI builds are unsigned simulator builds. They do not install an app on a physical iPhone or produce a TestFlight-ready package.
- No Mac is required for the planned GitHub-hosted macOS CI build, but a physical iPhone test and distribution setup remain separate gates.
