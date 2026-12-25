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
6. **Device validation and distribution** — test on physical iPhones. Signing, TestFlight, and App Store distribution require account setup and may require paid Apple Developer Program membership.

## Verification status

- The current project regression workflow passed **233/233 tests** on branch `feat/multi-conversation-history` ([run #51747799626](https://github.com/NappyHammer/project-freedom/actions/runs/51747799626)). This includes conversation-first navigation, local/cloud history state, sign-out cleanup, automatic scroll-to-latest, and the UI contract checks.
- The native workflow's Swift core test job passed on commit `900a425f890ec3e9773edfab945f0a9d6cd86264` ([run #51747799605](https://github.com/NappyHammer/project-freedom/actions/runs/51747799605)).
- The unsigned iOS Simulator job for that same commit was still queued at the last status check. Do not treat the current branch as simulator-build-verified until that job completes successfully. An earlier simulator build passed on the prior native baseline ([run #51713880367](https://github.com/NappyHammer/project-freedom/actions/runs/51713880367)); it does not validate subsequent changes.
- The backend/browser regression suite and Worker checks are maintained separately. The Worker supports native URLSession requests without an Origin header, with request-authentication and cross-origin rejection coverage; see [the native API contract](NATIVE-API-CONTRACT.md).
- The native app includes Apple sign-in, cloud chat/history, local PocketPal chat, task approvals/retry, image generation, bounded read-only text-file import, account export/deletion, Memoh connector management/chat, and on-device Calendar & Reminders. These integrations still require live-provider and physical-device validation.
- CI builds are unsigned simulator builds. They do not install the app on a physical iPhone or produce a TestFlight-ready package.

## Current limitations

- Cloud sign-in, chat/history, tasks, images, account controls, and Memoh features still depend on Firebase/Apple provider setup, the server-side Firebase email allowlist, and a reachable deployed Worker/Memoh service. Local-only PocketPal mode does not require a Freedom account, Apple Developer membership, or Worker access, but it does require PocketPal to be installed/configured on the same device.
- The Cloudflare Worker deployment and health smoke test passed ([run #51676920298](https://github.com/NappyHammer/project-freedom/actions/runs/51676920298)). Actual Firebase/Apple sign-in from the native app, a real user's authenticated chat/task flow, and the complete native-to-Worker acceptance path remain unverified.
- CI builds are unsigned simulator builds. They do not install an app on a physical iPhone or produce a TestFlight-ready package.
- No Mac is required for the planned GitHub-hosted macOS CI build, but a physical iPhone test and distribution setup remain separate gates.


## Latest native capability additions (2026-12-24)

- Explore (opened from the app menu) contains Calendar & Reminders, which uses EventKit to list upcoming events and incomplete reminders, add a one-hour event, add a reminder, and mark a reminder complete. Calendar and Reminders access are requested through Apple's permission APIs; denied/restricted access directs the user to iPhone Settings.
- Siri and Shortcuts expose two App Intents: create a reminder with a due date, and create a one-hour calendar event at a selected start time. Both validate the title, request the relevant EventKit permission, and call Apple's confirmation flow before saving. These intents create items only; they do not edit or delete existing items.
- Failed background text tasks now expose a user-initiated Retry action. The backend accepts retry only for a previously approved failed task whose approval digest still matches; it records an audit event and schedules execution. There is no automatic retry loop and retry does not grant new external-action permissions.
- Hosted Linux Swift tests and the unsigned iOS Simulator build passed for the retry implementation. Simulator compilation does not validate Siri phrase discovery, EventKit permission prompts, confirmation UI, or persistence on a physical iPhone.
