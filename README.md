# Project Freedom

An iPhone-first personal AI assistant prototype.

## Current build
- On-device chat using WebLLM 0.2.89, with SmolLM2 360M q4f16 (376 MB, requires shader-f16), a q4f32 compatibility fallback (580 MB, no shader-f16 requirement), and a stronger Qwen2.5 0.5B option (945 MB).
- Browser downloads model weights and runs inference locally with WebGPU where supported; compute runs in a dedicated module worker so the chat UI remains responsive.
- Local notes are included as chat context; recent chat history is stored in browser storage.
- Local inference does not require a hosted AI account or API key. The optional Memoh agent connection requires a Memoh account and a configured server.
- The selected model's catalogued GPU-memory requirement is approximately 376 MB, 580 MB, or 945 MB; initial weight downloads are separate. The app checks that each selected model ID exists in WebLLM's bundled catalog before starting the worker. The smaller model is the default, but it is less capable. Use Safari 26 or later on iOS 26, open the app in Safari rather than an in-app browser, and keep the page open on Wi-Fi. Actual adapter availability and memory headroom vary by device. Local chat streams responses, supports stopping generation, and lets the user unload the model to release GPU memory when finished.

## Try it
Open the GitHub Pages app in a WebGPU-capable browser, choose **Load local AI**, and wait for download/initialization. Keep the page open. If WebGPU is unavailable or memory is insufficient, inference may not run on that device. iPhone browser memory limits can still terminate even a small model; this has not yet been validated on the target phone.

See [`docs/IOS-TEST-PLAN.md`](docs/IOS-TEST-PLAN.md) for the manual iPhone checklist and expected results.

## Automated tests

Run `npm test` with Node.js 22 or newer to execute the background-agent API and browser UI contract regression tests. GitHub Actions also syntax-checks the browser app, service worker, and dedicated model worker on pushes and pull requests.

## Background agent foundation

A separate Cloudflare Worker and Durable Object service is scaffolded under `backend/`, with approval-required tasks, per-user task/action/audit storage, a metadata-only audit log, and a foreground local-model runner. Cloudflare Access verifies user identities and partitions the server data; the shared-token prototype is disabled by default. The secure Memoh bridge encrypts each user's bearer token at rest, proxies typed REST and connector operations, proactively refreshes JWTs, and relays live chat through a short-lived, single-use WebSocket ticket. Access users can export all retained server tasks, action proposals, audit events, and Memoh connection metadata; this excludes local browser chat/notes, Memoh chat history, and provider credentials. Account deletion clears that user's server-side Freedom data and saved Memoh session, but does not delete local browser data, the upstream Memoh account, or third-party provider credentials. The local WebLLM model can draft up to eight typed action proposals without tools or network access; users can review, approve, or cancel proposals. Approval does not execute actions: the durable cloud planner/executor and external tool adapters are not connected. The whole product is **not** production-ready because live Cloudflare Access/Memoh/Connect-It and physical iPhone testing remain outstanding, and upstream token revocation and full account lifecycle controls are incomplete. Local task execution still requires the iPhone app and local model to stay active. The static iPhone-first PWA shell is published on GitHub Pages at [https://nappyhammer.github.io/project-freedom/](https://nappyhammer.github.io/project-freedom/). This does **not** mean the Cloudflare Worker backend is deployed: task/action APIs, per-user server data, secure Memoh bridge, and connector proxy features remain unavailable until the Worker is configured. To enable those features, configure Cloudflare API credentials, the `FREEDOM_ENCRYPTION_KEY` secret, and the exact `FREEDOM_APP_ORIGIN`, `MEMOH_API_BASE_URL`, `CF_ACCESS_TEAM_DOMAIN`, and `CF_ACCESS_AUD` variables, create and test the Cloudflare Access application/allow policy, then run the separate manual Worker deployment workflow only after explicit authorization. See [`backend/README.md`](backend/README.md).

## Not connected yet
Web search, image generation, email, file access, and iPhone actions are not implemented. The assistant is instructed not to claim it can perform them. Future consequential actions require a separate approval and permission system.

## iOS limits
A PWA cannot freely control other iPhone apps or access private app data. Native integrations must use supported Apple APIs, Shortcuts, App Intents, and explicit permissions.


## Memoh integration (bootstrap stage)

Project Freedom is being prepared to use [Memoh](https://memoh.ai/) as its hosted agent runtime. The iPhone app now offers two connection modes. The secure server-side mode requires Cloudflare Access, sends credentials to the Worker over HTTPS, encrypts the Memoh token per user with AES-256-GCM, and proxies bot discovery, chat-session listing/creation, message history, and Connect-It service management without exposing the token to the browser. Live chat is relayed through a 30-second encrypted, single-use ticket bound to the Access user's namespace and selected bot. The ticket is sent in the WebSocket subprotocol, consumed once by the Worker, and never put in the URL; the Worker authenticates to Memoh using an Authorization header. The separate direct browser mode is development-only: it sends credentials to the configured Memoh API and stores the returned access token in tab-scoped session storage. In that mode the PWA can create/list chat sessions, load recent message history, and send user messages over Memoh's query-token WebSocket stream, with a reconnect control for interrupted sessions. It displays pending tool-approval requests and sends one-time approve/reject responses; persistent allow-always decisions are intentionally excluded. Before sending chat messages, the UI requires the user to attest that the selected Memoh bot is configured to require approval for every external tool. This is a user attestation, not a server-enforced policy check: do not use a bot with auto-allowed tools. The UI can send a run-abort request, answer Memoh user-input decisions (text, single-select, and multi-select), and surface background-task status/output in the conversation; server control acknowledgements are reflected in the interface. These controls have not been verified against a live server. Full streaming-state reconciliation and end-to-end live-server verification remain outstanding. The Tools view also lists the selected bot's existing Connect-It services, lets the user enable or disable them, prepares reauthorization links for services that need it, and disconnects a service only after an explicit confirmation; installing new Apps remains in Memoh's official Apps interface. Static UI contract regression checks are included in the Node test suite. The configured server origin is pinned for the lifetime of the tab-scoped token; changing the server requires disconnecting and signing in again. The direct browser-side token flow is a development bootstrap, not a production-grade credential boundary. It authenticates with a token in the WebSocket URL query string, so proxy/access logs and browser diagnostics may expose it. Use the secure server-side mode for staging account, chat, and connector management. The server-side WebSocket bridge uses Memoh's supported Authorization-header authentication and a short-lived one-time ticket; it still requires live staging and iPhone validation before production use.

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

The legacy Cloudflare task scaffold remains separate and is not the Memoh runtime. Do not represent it as deployed or executing tasks.
