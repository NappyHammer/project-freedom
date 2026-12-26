# Native iOS roadmap

## Direction

The native SwiftUI app is the primary long-term iPhone experience. The existing PWA remains available as a fallback and development surface while native capabilities are added incrementally.

## Current foundation

- Swift Package Manager module for platform-independent native domain code.
- SwiftUI conversation-first shell with a compact app menu for Explore and Settings, plus a separate conversation-history menu.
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
3. **Conversation and task integration** — cloud and local chat/history, task creation, review, approval, cancellation, and retry are connected. Conversation switching/creation/deletion is serialized behind visible loading state; the chat scrolls to the latest activity. Streaming, offline retry, and reconnect states still need device-level acceptance.
4. **Native capabilities** — local EventKit Calendar and Reminders listing/creation/completion plus Siri/Shortcuts App Intents for reminder and one-hour event creation are implemented. Every write requires a direct confirmation; physical-device acceptance remains outstanding. Notifications and broader device integrations remain future work.
5. **On-device inference** — the native app now has an optional PocketPal OpenAI-compatible local provider with Keychain API-key storage and no silent cloud fallback. Physical-device connectivity, background suspension, and model-memory behavior still require testing.
6. **Device validation and distribution** — test on physical iPhones. A GitHub-hosted macOS workflow now prepares Apple-managed cloud signing and a signed IPA; TestFlight upload is a separate manual opt-in. Apple Developer Program enrollment and App Store Connect API credentials are still required. See [iPhone TestFlight setup](IOS-TESTFLIGHT-SETUP.md).

## Verification status

Latest validated branch head: `e8053331846f17f9cb31a11b1ee404d8147d6a8f` on `feat/multi-conversation-history`.

- The project regression workflow passed **233/233 tests** on this exact commit ([run #51750411526](https://github.com/NappyHammer/project-freedom/actions/runs/51750411526)). The run also completed the Cloudflare Worker deployment dry-run successfully; it did not publish a deployment.
- The native workflow passed **58/58 Swift core tests** on this exact commit, including local conversation persistence/migration, PocketPal request validation, and bounded text-file import ([run #51750411541](https://github.com/NappyHammer/project-freedom/actions/runs/51750411541)).
- The same native workflow completed the **unsigned iOS Simulator build successfully** with Xcode 26.6 ([run #51750411541](https://github.com/NappyHammer/project-freedom/actions/runs/51750411541)). XcodeGen project generation and the simulator build both completed.
- The Worker/browser regression suite and native API contract are separate from the SwiftUI simulator build. The Worker supports native URLSession requests without an Origin header, with request-authentication and cross-origin rejection coverage; see [the native API contract](NATIVE-API-CONTRACT.md).
- These checks validate source-level regressions, the platform-independent Swift package, and simulator compilation. They do **not** validate UI behavior on a physical iPhone, Apple/Firebase sign-in, live Worker/Memoh connectivity, PocketPal connectivity, EventKit permission flows, Siri/Shortcuts behavior, or distribution signing.
- CI output is an **unsigned simulator app**, not an installable signed iPhone package or TestFlight build.

## Current limitations

- Cloud sign-in, chat/history, tasks, images, account controls, and Memoh features still depend on Firebase/Apple provider setup, the server-side Firebase email allowlist, and a reachable deployed Worker/Memoh service. Local-only PocketPal mode does not require a Freedom account, Apple Developer membership, or Worker access, but it does require PocketPal to be installed/configured on the same device.
- The Cloudflare Worker deployment and health smoke test passed ([run #51676920298](https://github.com/NappyHammer/project-freedom/actions/runs/51676920298)). Actual Firebase/Apple sign-in from the native app, a real user's authenticated chat/task flow, and the complete native-to-Worker acceptance path remain unverified.
- The regular CI build remains an unsigned simulator build. The separate cloud-signing workflow is prepared but has not run because Apple Developer membership and App Store Connect API secrets are not configured. It does not install an app on a physical iPhone.
- No Mac is required for the planned GitHub-hosted macOS CI build, but a physical iPhone test and distribution setup remain separate gates.


## Latest native capability additions (2026-12-24)

- Explore (opened from the app menu) contains Calendar & Reminders, which uses EventKit to list upcoming events and incomplete reminders, add a one-hour event, add a reminder, and mark a reminder complete. Calendar and Reminders access are requested through Apple's permission APIs; denied/restricted access directs the user to iPhone Settings.
- Siri and Shortcuts expose two App Intents: create a reminder with a due date, and create a one-hour calendar event at a selected start time. Both validate the title, request the relevant EventKit permission, and call Apple's confirmation flow before saving. These intents create items only; they do not edit or delete existing items.
- Failed background text tasks now expose a user-initiated Retry action. The backend accepts retry only for a previously approved failed task whose approval digest still matches; it records an audit event and schedules execution. There is no automatic retry loop and retry does not grant new external-action permissions.
- Hosted Linux Swift tests and the unsigned iOS Simulator build passed for the retry implementation. Simulator compilation does not validate Siri phrase discovery, EventKit permission prompts, confirmation UI, or persistence on a physical iPhone.

## Latest native capability additions (2026-12-26; PR #200 pending simulator validation)

- The native chat composer now has separate Photos and Files actions. Photos are selected through Apple's PhotosPicker and analyzed locally with Apple Vision classification and text recognition after bounded image downsampling. Original photos are not uploaded by this action; the result is a local text summary, not general-purpose visual reasoning or a hosted vision-model response.
- Files import supports bounded plain-text attachments and local PDF text extraction through PDFKit. PDF input is capped at 5 MB and 25 pages, and extracted text is capped at 5,000 characters. Encrypted/invalid PDFs and image-only scanned PDFs without selectable text are rejected; scanned-PDF OCR is not implemented.
- Firebase's public web-app configuration is bundled with the PWA and the native app receives its public API key/project identifier through build configuration. This removes manual per-device Firebase project configuration, but does not replace server-side email allowlisting or real sign-in acceptance testing.
- The browser regression suite passes 378/378 tests and the Swift core suite passes 74/74 tests on PR #200 head `acd7bf0ca6cc9bbf6e48092d2fe533a28cdaef32`. The unsigned iOS Simulator workflow is still pending; these source changes must not be described as simulator-validated until that job succeeds.
