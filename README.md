# Project Freedom

A local-first, provider-independent personal AI platform with iPhone and desktop clients.

The architecture keeps model runtime, orchestration, memory, and capability contracts independent of any one operating system. iPhone is an important client, not the owner of the core; a user-owned PC or workstation is the intended higher-capability execution host, and hosted AI providers remain optional. The repository now includes an experimental desktop runtime, a first-party GGUF/Llama inference path, and a bounded local agent/development cycle alongside browser and native iOS clients. These desktop capabilities are implemented but remain subject to model-format, hardware, sandbox, and end-to-end acceptance limits; they are not a claim of unrestricted or production-ready autonomy. See [Independent AI Architecture](docs/INDEPENDENT-AI-ARCHITECTURE.md), the binding [Project Freedom Independence Decision](docs/INDEPENDENCE-DECISION.md), and [Verified Self-Improvement](docs/SELF-IMPROVEMENT-ARCHITECTURE.md).

## Current build
- On-device chat using WebLLM 0.2.89, with SmolLM2 360M q4f16 (376 MB, requires shader-f16), a q4f32 compatibility fallback (580 MB, no shader-f16 requirement), and a stronger Qwen2.5 0.5B option (945 MB).
- Browser downloads model weights and runs inference locally with WebGPU where supported; compute runs in a dedicated module worker so the chat UI remains responsive.
- Local notes are included as chat context; recent chat history is stored in browser storage.
- Local inference does not require a hosted AI account or API key. The optional Memoh agent connection requires a Memoh account and a configured server.
- Optional PocketPal AI integration lets the browser/PWA client use a model loaded in PocketPal through its OpenAI-compatible local API. The browser API key is tab-scoped and requests are non-streaming with a three-minute timeout; the native app has a separate Keychain-backed integration. See [`docs/POCKETPAL-SETUP.md`](docs/POCKETPAL-SETUP.md).
- The selected model's catalogued GPU-memory requirement is approximately 376 MB, 580 MB, or 945 MB; initial weight downloads are separate.
- The WebLLM JavaScript runtime is built from a pinned, GitHub-signature-verified upstream release and bundled as a same-origin asset. The app verifies the bundle's SHA-256 manifest before importing it, and the service worker caches the runtime on first model load. The first model load still needs network access to fetch the runtime bundle, model weights, and model-library assets; after those files are cached, offline inference depends on browser storage and WebGPU support. The app checks that each selected model ID exists in WebLLM's bundled catalog before starting the worker. The smaller model is the default, but it is less capable. Use Safari 26 or later on iOS 26, open the app in Safari rather than an in-app browser, and keep the page open on Wi-Fi. Actual adapter availability and memory headroom vary by device. Local chat streams responses, supports stopping generation, and lets the user unload the model to release GPU memory when finished.

## Independent core foundations

The provider-neutral core now includes:
- `core/model-runtime.js`: explicit local, user-hosted, and opt-in hosted model adapters.
- `core/capability-registry.js`: versioned capability contracts with readiness, permission, cancellation, progress, and output-validation checks.
- `core/task-orchestrator.js`: bounded dependency plans with concurrent independent steps and failure-aware dependency handling.
- `core/memory-store.js`: asynchronous, namespaced memory contract with browser Web Storage support, explicit corruption handling, and bounded JSON records.
- `core/node-file-memory-adapter.js`: private-permission Node.js file adapter for a user-owned workstation.
- `ios/Sources/FreedomCore/MemoryStore.swift`: native Swift memory contract and protected app-local file adapter.

The browser's local-chat path uses the model registry for WebLLM and PocketPal, and uses the capability registry/orchestrator to prepare bounded local notes and conversation context. The browser local-chat path stores notes and local conversation history through the memory contract, migrating the previous browser keys in place. Native iOS conversation history now uses the same Swift memory contract through a compatibility adapter that preserves its existing on-device file location and legacy migration behavior. A Node.js workstation file adapter is wired into the experimental desktop composition and its bounded capability/task orchestration. These adapters are local-only: they do not provide cross-device sync or encryption at rest. See [Independent AI Architecture](docs/INDEPENDENT-AI-ARCHITECTURE.md) for the implementation boundary and next integration steps.


## User-owned desktop runtime (experimental)

The desktop host in `desktop/runtime.js` reuses the provider-neutral model runtime and can connect to an OpenAI-compatible inference server running on the same machine (for example, a locally managed Ollama or llama.cpp server). It authenticates model/chat routes, applies an explicit CORS allowlist, limits request size and concurrent inference, and never opts into hosted models implicitly. The local inference adapter rejects non-loopback endpoints to avoid turning the desktop host into a general network proxy.

The launcher in `desktop/start.js` creates a private per-user data directory, manages a self-signed HTTPS certificate, and starts the owner dashboard on port 8765. The owner dashboard supports one-time pairing sessions, explicit approval, per-device permission scopes, and revocation. The iPhone client pins the desktop certificate after an explicit fingerprint comparison and stores device credentials in Keychain. The Windows x64 installer workflow bundles Node.js and OpenSSL, adds Start Menu and desktop shortcuts, and opens the local dashboard. It is an experimental, unsigned installer artifact—not a public release or Windows service. Its system-tray controller runs the host without a terminal, opens the dashboard, exposes an activity log, and stops the host when requested. Firewall permission may be needed. Physical iPhone-to-PC acceptance testing remains outstanding.

For manual development launch, use `npm run desktop:start` with Node.js 22 or newer and OpenSSL installed. For the packaged Windows build, see [Desktop host and iPhone pairing](docs/DESKTOP-PAIRING.md) and the `Windows desktop installer` GitHub Actions workflow. To connect a user-owned local model server, follow [Local model setup](docs/LOCAL-MODELS.md). To run the first-party offline GGUF/Llama model and local agent, see [Owned GGUF Llama engine](docs/OWNED-GGUF-LLAMA-ENGINE.md) for the explicit model-path, license-record, independence-mode, and permission setup.


### Desktop memory and capability integration

The experimental desktop composition in `desktop/freedom-runtime.js` wires the Node file adapter into the shared `MemoryStore`, registers bounded note read/write capabilities, and runs them through the shared `CapabilityRegistry` and `TaskOrchestrator`. Authenticated endpoints expose capability availability and bounded task plans. Memory permissions are configured by the desktop owner and default to none; paired clients receive only explicitly approved scopes. The initial capability set only reads/writes JSON notes under the configured private memory directory—there is no shell, arbitrary file, or operating-system command capability.

## Native iOS app status

The SwiftUI iPhone app opens directly into a conversation-first chat screen. Its compact app menu leads to Explore and Settings, while a separate history menu switches or creates conversations. Explore groups on-device Calendar & Reminders, a local-only Photos & PDFs screen (Vision classification/OCR and bounded PDFKit text extraction), image generation, background tasks, approvals, connected-agent chat, and connectors. The app includes Sign in with Apple through Firebase, authenticated cloud chat/history, local PocketPal chat with Keychain-backed credentials, explicit task approval and retry controls, cloud account export/deletion, Memoh account and connector management, streaming Memoh agent chat with one-time tool approvals and structured user-input forms, and EventKit Calendar & Reminders. Siri and Shortcuts can create a reminder or a one-hour calendar event through App Intents; each write requires iOS permission and an explicit confirmation.

The native source and core regression tests are in the repository, and hosted GitHub Actions have successfully compiled the unsigned iOS Simulator target. This is not a signed device install or TestFlight-ready build. Physical-iPhone acceptance, Siri/Shortcuts discovery and confirmation testing, Firebase/Apple provider configuration, production Worker secrets, live Memoh staging validation, and Apple signing/distribution access remain outstanding. Do not treat a successful simulator build as proof of device behavior or live provider connectivity.

See [the native iOS roadmap](docs/NATIVE-IOS-ROADMAP.md), [native API contract](docs/NATIVE-API-CONTRACT.md), and [iPhone test plan](docs/IOS-TEST-PLAN.md).

The native iOS app also includes a Project Freedom-owned GGUF v3 inference path for Llama and compatible Mistral layouts, with a safe renderer for common Llama 3, ChatML, Gemma, and Mistral chat templates, RAM-aware resource guardrails, CPU inference, and optional Metal quantized matrix-vector kernels. Import a compatible GGUF model in **Local Models** to use it. This remains experimental: tokenizer/model-family coverage, Apple GPU parity, and physical-iPhone memory, thermal, and sustained-generation acceptance still require validation. See [Native GGUF decoding](docs/NATIVE-GGUF-DECODING.md) and [iOS memory budgets](docs/IOS-LOCAL-MODEL-MEMORY-BUDGETS.md).

## Free iPhone-only setup

Use the [no-hosting, no-subscription iPhone setup](docs/PHONE-ONLY-FREE-SETUP.md) to run local chat without Memoh, a paid AI provider, or a cloud server. Memoh and PocketPal are optional integrations, not prerequisites. The guide also explains the current iPhone background-execution and native-app release limits.

## Try it
Open the GitHub Pages app in a WebGPU-capable browser, choose **Load local AI**, and wait for download/initialization. Keep the page open. If WebGPU is unavailable or memory is insufficient, inference may not run on that device. iPhone browser memory limits can still terminate even a small model; this has not yet been validated on the target phone.

See [`docs/IOS-TEST-PLAN.md`](docs/IOS-TEST-PLAN.md) for the manual iPhone checklist and expected results. For the optional iPhone-hosted PocketPal local API provider, see [`docs/POCKETPAL-SETUP.md`](docs/POCKETPAL-SETUP.md).

## Automated tests

Run `npm test` with Node.js 22 or newer to execute the background-agent API and browser UI contract regression tests. GitHub Actions also syntax-checks the browser app, service worker, and dedicated model worker on pushes and pull requests.

## Background agent foundation

The Cloudflare Worker and Durable Object service is deployed under `backend/`. The cloud agent supports authenticated chat, multi-provider read-only web search, public HTTPS webpage reading, private per-user notes/history, and approval-gated text research/writing tasks that can run in the background. Firebase Authentication or Cloudflare Access partitions server data by user; the shared-token prototype is disabled by default. The optional secure Memoh bridge encrypts each user's bearer token at rest, proxies typed REST and connector operations, proactively refreshes JWTs, and relays live chat through a short-lived, single-use WebSocket ticket. The local WebLLM model can also draft typed external-action proposals for review. Important distinction: approved text tasks can run through the cloud task runner, but approving an external-action proposal does **not** execute an email, file change, purchase, post, or other third-party side effect; external action adapters are not connected. Health checks and automated deployments now verify the live Worker endpoint and per-user authentication configuration. The product is not yet production-ready: physical iPhone/WebGPU and live Memoh/connector end-to-end testing, upstream token revocation, and complete account lifecycle controls remain outstanding. See [`backend/README.md`](backend/README.md), [`docs/FIREBASE-SETUP.md`](docs/FIREBASE-SETUP.md), and [`docs/CLOUD-AGENT.md`](docs/CLOUD-AGENT.md).

## Image model configuration

The cloud image generator uses Cloudflare Workers AI. Its default model is FLUX.1 schnell; deployments can select another compatible Cloudflare Workers AI model by setting the Worker environment variable FREEDOM_IMAGE_MODEL_ID to that model's documented @cf/... identifier. If unset, the default remains unchanged. This setting only selects a model: it cannot change the model's learned capabilities, license, or provider-side content rules. Availability and free-tier allowance depend on Cloudflare's current catalog and account limits. Never put provider credentials in browser code.

## Capability gaps

- **Connected:** cloud web search and public webpage reading; private cloud notes/history; approval-gated background text research/writing; prompt-based image generation through FLUX.1 schnell; and a browser-based long-form video compilation editor that stitches multiple local video files or direct HTTPS MP4/WebM sources (up to 30 minutes of source footage per export) with source audio where supported. The experimental AI scene studio still creates short camera-animated image-story videos rather than native frame-by-frame AI footage.
- **Optional:** Memoh bot and connector integration. Connector availability and cost depend on the configured Memoh server and its Apps.
- **Video studio limitations:** long-form compilation runs locally in real time and depends on browser MediaRecorder, Web Audio, device performance, available storage, and keeping the page open. Direct internet sources must be HTTPS media-file URLs with permissive CORS; YouTube/social pages, DRM-protected streams, paywalls, and ordinary webpage URLs are not imported. This initial editor stitches clips in supplied order, supports per-clip URL trim ranges (`URL | start seconds | end seconds`), and adds a title/clip counter; AI-driven content understanding, automatic highlight selection, intelligent reordering, transitions, generated narration, and music editing remain future work. The AI scene studio makes short videos from generated still-image scenes with pan/zoom, not continuous AI motion. The scene studio includes an age-confirmed mature-theme mode for non-explicit fictional adult romance/sensual storytelling; the connected free image model is not represented as supporting explicit sexual video generation. Native text-to-video services listed in Cloudflare's catalog are third-party services and may incur separate charges; they are not enabled by default.
- **Not yet integrated into the core app:** direct Gmail/Outlook email and third-party cloud-file provider APIs. Native iPhone Calendar and Reminders access is implemented locally through EventKit, and Siri/Shortcuts creation intents are implemented; physical-device acceptance is still outstanding. External write actions must remain behind explicit approval and least-privilege permissions.

## iOS limits
A PWA cannot freely control other iPhone apps or access private app data. Native integrations must use supported Apple APIs, Shortcuts, App Intents, and explicit permissions.


## Memoh integration (bootstrap stage)

Project Freedom is being prepared to use [Memoh](https://memoh.ai/) as its hosted agent runtime. The iPhone app now offers two connection modes. The secure server-side mode requires a verified Firebase or Cloudflare Access identity, sends credentials to the Worker over HTTPS, encrypts the Memoh token per user with AES-256-GCM, and proxies bot discovery, chat-session listing/creation, message history, and Connect-It service management without exposing the token to the browser. Live chat is relayed through a 30-second encrypted, single-use ticket bound to the Access user's namespace and selected bot. The ticket is sent in the WebSocket subprotocol, consumed once by the Worker, and never put in the URL; the Worker authenticates to Memoh using an Authorization header. The separate direct browser mode is development-only: it sends credentials to the configured Memoh API and stores the returned access token in tab-scoped session storage. In that mode the PWA can create/list chat sessions, load recent message history, and send user messages over Memoh's query-token WebSocket stream, with a reconnect control for interrupted sessions. It displays pending tool-approval requests and sends one-time approve/reject responses; persistent allow-always decisions are intentionally excluded. Before sending chat messages, the UI requires the user to attest that the selected Memoh bot is configured to require approval for every external tool. This is a user attestation, not a server-enforced policy check: do not use a bot with auto-allowed tools. The UI can send a run-abort request, answer Memoh user-input decisions (text, single-select, and multi-select), and surface background-task status/output in the conversation; server control acknowledgements are reflected in the interface. These controls have not been verified against a live server. Full streaming-state reconciliation and end-to-end live-server verification remain outstanding. The Tools view also lists the selected bot's existing Connect-It services, lets the user enable or disable them, prepares reauthorization links for services that need it, and disconnects a service only after an explicit confirmation; installing new Apps remains in Memoh's official Apps interface. Static UI contract regression checks are included in the Node test suite. The configured server origin is pinned for the lifetime of the tab-scoped token; changing the server requires disconnecting and signing in again. The direct browser-side token flow is a development bootstrap, not a production-grade credential boundary. It authenticates with a token in the WebSocket URL query string, so proxy/access logs and browser diagnostics may expose it. Use the secure server-side mode for staging account, chat, and connector management. The server-side WebSocket bridge uses Memoh's supported Authorization-header authentication and a short-lived one-time ticket; it still requires live staging and iPhone validation before production use.

### Activate the agent

Copy the operating instructions from [`docs/PROJECT-FREEDOM-MEMOH-INSTRUCTIONS.md`](docs/PROJECT-FREEDOM-MEMOH-INSTRUCTIONS.md) into the Memoh bot's system instructions. They define the intended autonomy and approval policy but do not grant capabilities that are not connected.

1. Open https://app.memoh.net/ and create/sign in to your Memoh account.
2. Create a bot named **Project Freedom**.
3. Paste in the instructions linked above and configure the bot's tool-approval policy.
4. In the bot's **Apps** tab, install and authorize only the connectors you need. Availability depends on the Memoh server; the agent cannot use a connector until it is configured and enabled.
5. Use Memoh's official web app for sensitive work. Use the secure server-side bridge for staging chat and REST management. Direct browser mode remains development-only.

### Safety defaults

Keep external messages, public posts, purchases, destructive file changes, production changes, and account/security changes behind explicit human approval. Start integrations read-only where possible. Never place Memoh passwords, session cookies, API keys, or OAuth tokens in this public repository or the iPhone PWA source.

### Integration status

- [x] Add an iPhone-friendly launch point to Memoh.
- [x] Document account and bot setup and safe permission defaults.
- [x] Implement the server-side Memoh REST and one-time-ticket WebSocket bridge; [ ] validate it against the live pinned Memoh deployment and actual iPhone.
- [ ] Sync task status and approvals between Project Freedom and Memoh.
- [ ] Validate the live iPhone workflow and connected tools.

The Cloudflare task service remains separate from Memoh. It is deployed and supports authenticated background text research/writing tasks, but it is not a Memoh runtime and does not execute external email, file, calendar, purchase, or posting actions. Task creation accepts optional `Idempotency-Key` values of 1–128 printable ASCII characters without spaces; matching retries return the original task and mismatched payloads return HTTP 409. Replay records are retained for 24 hours with a bounded 500-record cap.


## Optional free local image generation

The image studio can optionally send image jobs to a ComfyUI server controlled by the user. Install ComfyUI on a compatible Windows, Linux, or Apple Silicon computer, download an image checkpoint whose license and capabilities fit the intended use, then enter the reachable ComfyUI URL and exact checkpoint filename in the image studio. The browser integration uses ComfyUI's `/prompt`, `/history/{prompt_id}`, and `/view` API routes. Configure ComfyUI CORS for the Project Freedom origin. For a remote computer, use a secure authenticated HTTPS tunnel; do not expose the unauthenticated ComfyUI port publicly. The local model and computer determine whether adult imagery is supported; Cloudflare FLUX remains the default fallback and retains its own provider filters. No paid API is added. This requires user-owned hardware, electricity, disk space, and model downloads; it is not a hosted GPU service.


## Self-improvement

Project Freedom's self-improvement roadmap is documented in [`docs/SELF-IMPROVEMENT.md`](docs/SELF-IMPROVEMENT.md). Scheduled Dependabot updates now propose dependency and GitHub Actions updates through pull requests. The app can submit bounded AI-generated code candidates to an isolated GitHub Actions runner for validation and reviewable pull-request creation. This does not authorize automatic merging or deployment; the model does not receive repository write credentials. A real authenticated app-to-PR-to-status end-to-end acceptance test and human review remain outstanding.


## Desktop host and device pairing

The experimental website-to-Windows connection page and its iPhone certificate-trust steps are documented in [`docs/WEB-DESKTOP-PAIRING.md`](docs/WEB-DESKTOP-PAIRING.md). The browser client is `desktop-connect.html`; it uses a separate in-memory device credential and never asks for the desktop owner token.


The desktop runtime now includes a browser-based owner dashboard and managed local HTTPS certificate setup.

### Start the desktop host

Requirements: Node.js 22 or later and OpenSSL available on the desktop. From the repository root:

```sh
npm run desktop:start
```

On first launch the host:

- Creates a private data directory at `~/.project-freedom` (Windows uses the current user's home directory).
- Generates a self-signed RSA HTTPS certificate covering localhost and the machine's current network addresses. The private key is stored with owner-only permissions; certificates renew automatically when they approach expiry or no longer cover the current addresses.
- Generates a random owner token and stores it in the private data directory. The token is printed only once; keep it private.
- Starts the HTTPS dashboard on port 8765 (override with `FREEDOM_DESKTOP_PORT`).

On POSIX systems, the launcher applies owner-only directory and key/token file modes. On Windows, Node.js cannot set full NTFS ACLs; protection relies on the current user's home-directory ACLs, so keep the Windows account profile private. If the certificate must be regenerated because it is expiring or no longer covers a current network address, its fingerprint changes and iPhones must be paired again.

Open the dashboard at the HTTPS localhost URL printed by the launcher. Paste the owner token from the first-launch output. For iPhone pairing, use the LAN HTTPS address printed by the launcher. The iPhone and desktop must be able to reach each other; allow the host through the operating-system firewall if prompted. The launcher does not change firewall rules or expose ports through a router.

The generated certificate is self-signed. The iPhone displays its SHA-256 fingerprint before sending secrets. Compare that value against the fingerprint shown in the desktop dashboard/startup output and explicitly confirm the match on the iPhone. Do not accept a fingerprint sent only through the network connection being verified.

### Pair an iPhone

1. Unlock the desktop dashboard with the owner token.
2. Choose **Create pairing code**. Keep the one-time session ID and code private and use them promptly.
3. In Project Freedom on iPhone, open **Connect desktop** from the app menu. Enter the desktop's LAN HTTPS address, session ID, and one-time code.
4. Inspect the certificate identity on the iPhone. Compare the complete SHA-256 fingerprint with the desktop dashboard. Confirm only if they match exactly.
5. Select **Pair this iPhone**. The iPhone submits a random device secret over pinned HTTPS and waits for owner approval.
6. In the desktop dashboard, review the pending device name and approve only the permissions it needs. The iPhone receives its credential once and stores it in Keychain.

The dashboard lists paired devices and can revoke their credentials. Removing a desktop from the iPhone only deletes its local Keychain record; revoke it in the desktop dashboard as well when retiring or losing a device.

### Security and current boundaries

- The owner token is separate from per-device credentials and is never sent to the iPhone.
- The desktop stores device credential digests, not plaintext device tokens.
- The iPhone stores its credential in Keychain with `WhenUnlockedThisDeviceOnly` accessibility.
- Pairing requests are short-lived; pairing codes are single-use; credential delivery is bound to a random secret held by the requesting iPhone.
- Each device receives only the explicitly approved route scopes. Revocation invalidates the device token.
- The dashboard keeps the owner token only in the active browser tab and does not persist it in browser storage.
- The self-signed certificate is pinned by the iPhone after explicit out-of-band fingerprint comparison. Do not disable pinning or bypass the comparison.
- Pending sessions and requests are held in memory and are lost if the desktop host restarts. Persistent approved device records remain in the private data directory.
- The desktop host is a Node.js service and browser dashboard, not yet a native packaged desktop installer or background service. The host must be started by the user, and firewall permission may be needed.
- Physical iPhone-to-PC acceptance testing still requires an actual workstation and iPhone on a reachable network. Simulator build success is not physical-device validation.
