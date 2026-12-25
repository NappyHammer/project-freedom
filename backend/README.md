# Background agent service

## Free-tier deployment target

The Durable Object namespace is configured with the SQLite storage backend (`new_sqlite_classes`), which is supported on Cloudflare Workers Free. The Free plan has daily request/compute and SQLite row/storage limits; when a free limit is exceeded, requests can fail until the limit resets rather than automatically upgrading the account. Do not switch this account to Workers Paid for this project. The initial `v1` SQLite migration must be deployed before this namespace is first created. If a legacy KV-backed `FreedomState` namespace has already been provisioned, stop and plan a safe migration instead of changing its storage backend in place; Cloudflare does not support changing an existing namespace's storage backend.

This service includes an authenticated Workers AI cloud-chat runtime, Durable Object-backed task records, and an alarm-driven background runner for approved text-only research and writing tasks. It is not an unrestricted autonomous agent or an external-action executor.

## Current capabilities

- Cloudflare Worker entry point, Durable Object-backed task records, and Cloudflare Workers AI binding for the cloud chat runtime.
- Task creation/listing, approval/cancellation, five-minute execution leases, lease renewal/recovery, and bounded text result storage. Task and action proposal creation are each capped at 20 per user per minute; Memoh login is capped at five per 15 minutes and WebSocket tickets at 30 per minute.
- Strict JSON validation, streamed 16 KB body limit, exact-origin CORS, no-store responses, and transactional idempotency keys. In Firebase Authentication mode the Worker also accepts requests that send no `Origin` header at all, so the native iOS client can authenticate with a bearer ID token; any request that does send an `Origin` must still match `FREEDOM_APP_ORIGIN` exactly.
- Approval digests bound to task ID, title, and details. The digest stays server-side and is checked again before a claim; a changed task requires fresh approval.
- Cloud chat uses `@cf/zai-org/glm-4.7-flash`, with multi-provider read-only web search, public HTTPS page reading, per-user conversation history, and private notes. Explicit search commands bypass model inference. The Workers AI free allowance is quota-limited.
- Approved text-only tasks can run in the background through a Durable Object alarm using Workers AI, even when the PWA is closed. The PWA also has a local-device runner for users who prefer local inference; that runner requires the page to stay foregrounded. Neither runner can send email, change files, purchase items, post externally, or operate arbitrary apps.
- Typed action proposals now pass through the Access-scoped API and Durable Object. The server stores an immutable proposal separately from mutable state, binds approval to a canonical SHA-256 digest, requires explicit confirmation for consequential actions, and consumes approval atomically when an internal executor claims a five-minute lease. The claim/complete/fail routes are Durable Object-internal only; no public client can claim work. No external tool executor is connected yet.
- An optional Memoh bridge sends credentials to one operator-configured HTTPS Memoh API endpoint, stores the returned access token as an AES-256-GCM envelope in the authenticated user's Durable Object, refreshes expiring access JWTs server-side, applies a per-user login attempt limit, and never returns the Memoh bearer token to the browser.
- The secure PWA mode proxies typed bot, session, message-history, and connector REST routes through the Worker. Live chat uses a 30-second, single-use encrypted ticket in the WebSocket subprotocol; the Worker decrypts it, consumes its nonce transactionally, and connects upstream using the Memoh bearer token in an Authorization header. The provider token never enters the browser URL or WebSocket subprotocol. The relay rejects frames larger than 512 KB and closes overloaded peers when buffered output exceeds 1 MB. Direct browser mode remains development-only.

## Authentication modes

### Firebase Authentication mode (no-card path)

The Worker verifies Firebase Secure Token JWTs, requires a verified email claim, and checks the `FIREBASE_ALLOWED_EMAILS` allowlist before deriving a per-user Durable Object namespace. The PWA currently signs in with email/password; the native iOS app signs in with Apple through Firebase. See [the Firebase setup guide](../docs/FIREBASE-SETUP.md). Keep Firebase on Spark and do not attach billing or upgrade to Blaze without a separate decision.

### Cloudflare Access mode (per-user task isolation)

The Worker verifies the Cloudflare Access JWT in the `Cf-Access-Jwt-Assertion` request header using the configured Access team's JWKS. It checks RS256 signature, issuer, audience, subject, expiry, and not-before. The verified subject is hashed into a per-user Durable Object namespace, isolating task lists and idempotency records between Access identities.

Configure these non-secret Worker variables:

- `FREEDOM_APP_ORIGIN`: exact HTTPS origin of the PWA, no path or trailing slash.
- `CF_ACCESS_TEAM_DOMAIN`: hostname only, for example `your-team.cloudflareaccess.com`.
- `CF_ACCESS_AUD`: the audience tag for the Cloudflare Access application protecting the API hostname.
- `MEMOH_API_BASE_URL`: the one HTTPS Memoh API base URL configured by the operator; the browser cannot choose an upstream host.
- Secret `FREEDOM_ENCRYPTION_KEY`: canonical base64 encoding of 32 random bytes used for AES-256-GCM session-token envelopes. Keep a protected backup; rotating it without re-encrypting stored envelopes will invalidate existing Memoh sessions.

In Cloudflare Zero Trust, create a self-hosted Access application for the API hostname and require identity for all ordinary API routes. Apply an allow policy only to the intended users. The API must receive Cloudflare's verified `Cf-Access-Jwt-Assertion` header. Configure a narrow path-based Access bypass for `/memoh/bots/*/web/ws` only: the Worker validates the exact PWA Origin and a 30-second encrypted single-use ticket issued by the Access-protected `POST /memoh/ws-ticket` route. Do not bypass any other API route. Validate the bypass and WebSocket handshake on the actual iPhone.

In the PWA task panel, enable **Use Cloudflare Access sign-in**. It sends browser credentials and does not send a shared bearer token. CORS credentials are allowed only for the exact `FREEDOM_APP_ORIGIN`.

Cloudflare Access now protects the task/action API, audit reads, and server-side Memoh REST/session bridge, with task, action, audit, and encrypted Memoh session state partitioned by verified Access subject. Audit records retain event type, entity ID, status, and timestamp only (no task details, passwords, or provider tokens), with a 90-day/2,000-event per-user cap. Task/action transitions are recorded in their Durable Object transaction; Memoh connector events are best-effort after upstream success. This is not a compliance-grade immutable audit log and does not yet provide Freedom-wide identity for every app feature, per-user quotas, upstream Memoh token revocation, or a durable cloud executor. The browser-direct Memoh/WebSocket mode remains development-only. Do not describe the whole app as multi-user production-ready.

### Shared-token prototype mode (isolated testing only)

The legacy shared bearer token and single global Durable Object are disabled by default. To use this mode for isolated development only, explicitly set Worker variable `FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE=true` and secret `FREEDOM_API_TOKEN`. Every client using that token shares the same task data. Never expose this mode to multiple users or the public internet.

If either Cloudflare Access setting is supplied without the other, protected routes fail with HTTP 503. If both are configured, Access mode takes precedence and the prototype token is ignored.

## Local development and tests

Use Node.js 22 or newer.

- `npm test` — browser syntax checks and Node regression suite.
- `npm run worker:dev` — local Wrangler development server.
- `npm run worker:deploy` — direct Wrangler deploy command; do not use until the deployment prerequisites and authorization are satisfied.

The tests cover task validation, digest binding/redaction, approval and lease transitions, CORS, Access JWT signature/claim validation, cross-user task/idempotency isolation, encrypted Memoh sessions, typed REST proxy routes, and one-time WebSocket ticket/proxy behavior using signed test tokens and mocked upstream sockets.

## Deployment workflow

The GitHub Actions workflow is manual-only (`workflow_dispatch`); opening or merging a pull request does not deploy the Worker. Dispatch it only after a release review. It runs regression tests, validates the Worker bundle and identity configuration, deploys to the existing Workers Free service, and smoke-tests the public health endpoint. For the no-card Firebase + cloud-agent setup it requires:

- Secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Use a scoped API token and keep the account on the Workers Free plan.
- Repository variables: `FIREBASE_PROJECT_ID` and `FIREBASE_ALLOWED_EMAILS` (the verified email address allowed to use the Worker). The exact PWA origin is pinned in `backend/wrangler.toml`.
- Optional Memoh bridge only: `MEMOH_API_BASE_URL` plus secret `FREEDOM_ENCRYPTION_KEY` (canonical base64 for 32 random bytes). The deployment workflow skips both when Memoh is not configured.
- Alternative identity option: instead of Firebase variables, set both `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` and configure a Cloudflare Access application/policy.

The workflow validates the selected identity configuration, then deploys the Worker with the Workers AI binding. The `workers.dev` route is explicitly enabled in `backend/wrangler.toml`. It does not provision a shared API bearer token, create Firebase/Access projects, or change the Cloudflare billing plan. Keep the account on Workers Free.

## API

- `GET /health` — public health metadata; `multiUserReady` remains false until the entire product, including Memoh, is isolated and validated.
- `GET /heartbeat` — authenticated scheduled heartbeat.
- `GET /audit` — Access-authenticated latest 100 metadata-only lifecycle events for the current user. Events are retained for up to 90 days (maximum 2,000 per user) and contain IDs/statuses only, not task details, message bodies, passwords, or bearer tokens.
- `GET /actions` — authenticated list of the current user's typed action proposals, with internal owner/lease fields redacted.
- `POST /actions` — create an allowlisted action proposal requiring approval. The server assigns its ID and owner; clients cannot choose another user.
- `POST /actions/:id/approve` — approve the exact proposal; consequential actions require `explicitConfirmation: true`. Approval expires within 15 minutes or at the action expiry, whichever comes first.
- `POST /actions/:id/cancel` — atomically cancel an unclaimed proposal and revoke any unused approval.
- `GET /tasks` — authenticated task list for the current Access identity or prototype namespace.
- `POST /tasks` — create an approval-required task with JSON `{"title":"...","details":"..."}`; optional `Idempotency-Key` must be 1–128 printable ASCII characters without spaces, is scoped to the current user namespace, and replays only an exact payload for 24 hours (500-record cap).
- `POST /tasks/:id/approve` — approve the task record for background text execution; a Durable Object alarm claims and runs it using Workers AI. The local-device runner remains available as a fallback.
- `POST /tasks/:id/claim` — claim an approved task and receive a short-lived lease token.
- `POST /tasks/:id/renew` — renew a currently valid lease.
- `POST /tasks/:id/complete` — store text output with the current lease token.
- `POST /tasks/:id/fail` — release a failed run for retry.
- `POST /tasks/:id/cancel` — cancel an open task.
- `GET /account/export` — Access-only JSON export of all retained server-side tasks (up to 200), action proposals (up to 200), audit events (up to 2,000), and Memoh connection metadata. Internal lease/digest fields, provider credentials, bearer tokens, local browser chat/notes, and Memoh chat history are excluded.
- `DELETE /account/data` — Access-only deletion of the current user's entire Freedom Durable Object storage, including task/action records, idempotency records, audit events, login and WebSocket-ticket throttle state, consumed ticket nonces, and the encrypted Memoh session; disabled in shared-token prototype mode.
- `GET /memoh/session` — report whether the current Access user's encrypted Memoh session exists; never returns the token.
- `POST /memoh/session` — send username/password to the operator-configured Memoh HTTPS host, encrypt its access token server-side, and store only the envelope plus a non-secret session generation/expiry. Five login attempts per user per 15 minutes are allowed. The Worker refreshes an expiring token when it is within two minutes of expiry.
- `DELETE /memoh/session` — delete the current user's encrypted Memoh session from Freedom storage; it does not revoke the upstream Memoh token.
- `POST /memoh/ws-ticket` — issue a 30-second, encrypted, single-use, user- and bot-bound WebSocket ticket. The ticket is intended for the `Sec-WebSocket-Protocol` header, not a URL.
- `GET /memoh/bots/:botId/web/ws` — WebSocket proxy. Requires the exact PWA Origin, `freedom-chat-v1`, and `freedom-auth.<ticket>` subprotocols. The Worker consumes the ticket, verifies it still matches the exact encrypted Memoh credential version, and authenticates upstream using the Authorization header supported by the pinned Memoh JWT middleware. Ticket issuance is limited to 30 per user per minute.
- `GET /memoh/bots` — list bots through the server-held Memoh token.
- `GET /memoh/bots/:botId/sessions?types=chat&limit=30` — list chat sessions for a bot.
- `POST /memoh/bots/:botId/sessions` — create a chat session with a validated title and local chat type.
- `GET /memoh/bots/:botId/messages?session_id=...&limit=30` — read conversation history.
- `GET /memoh/bots/:botId/connectors` — list connected services.
- `PATCH /memoh/bots/:botId/connectors/:connectionId` — change only the enabled flag.
- `DELETE /memoh/bots/:botId/connectors/:connectionId` — disconnect a service.
- `POST /memoh/bots/:botId/connectors/:connectionId/reauth` — request a provider reauthorization URL.

## Remaining production blockers

- Live chat now uses a short-lived, single-use encrypted ticket and an upstream Authorization header. Validate this flow against a live Memoh deployment, verify token redaction in the user's proxy/telemetry configuration, and add reconnect/session-expiry tests.
- Upstream Memoh token revocation, per-user memory lifecycle, quotas, complete cross-product deletion, audit export/retention policy, and tamper-evident audit storage.
- Durable server-side planner/executor that consumes action approvals atomically before side effects.
- Real integrations and sandboxed browser execution with restricted egress.
- Physical iPhone PWA/WebGPU tests and live Memoh/Cloudflare Access end-to-end tests.
- Operational monitoring, backup/recovery, key rotation, incident response, dependency/license review, and a private staging rollout.

No live account credentials are stored in this repository, and no deployment has been performed by these changes.


### Firebase Authentication mode (no-card option)

Firebase Authentication can provide per-user identity without Cloudflare Access. Use the Firebase Spark plan and enable the Email/Password provider; do not enable phone sign-in, link a Cloud Billing account, or upgrade to Blaze. The PWA stores Firebase's client configuration locally in the browser. The web API key and app ID are public client configuration, not server secrets. Require users to verify their email before using the Freedom API.

Configure the Worker variables `FIREBASE_PROJECT_ID` with the exact Firebase project ID and `FIREBASE_ALLOWED_EMAILS` with a comma-separated allowlist of verified email addresses. The Worker denies every other Firebase account, even if it can create an account in Firebase. Set `FREEDOM_APP_ORIGIN`; `MEMOH_API_BASE_URL` and `FREEDOM_ENCRYPTION_KEY` are optional and are needed only if you enable the Memoh bridge. Leave `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` unset when using Firebase. The Worker verifies RS256 Firebase ID tokens against Google's published Secure Token JWKS, checks issuer, audience, UID, expiry, issue/auth times, email verification, and allowed sign-in provider, then hashes the verified UID into an isolated Durable Object namespace. The browser sends the short-lived Firebase ID token in the Authorization header; the Memoh provider token remains encrypted server-side.

In the PWA, enter the Firebase project's web-app settings in the sign-in panel, create an account, verify the email, and sign in. Set the GitHub Actions repository variables `FIREBASE_PROJECT_ID` to the same project ID and `FIREBASE_ALLOWED_EMAILS` to the verified email address allowed to use the app (additional users can be comma-separated) before the manually authorized Worker deployment. The deployment workflow accepts either this Firebase setting or the existing Cloudflare Access team/audience pair. Never paste Firebase private service-account keys into the PWA or GitHub repository. Firebase web API keys are intended to be public, but restrict the key to the required APIs and authorized website origins in Google Cloud Console.

Firebase ID tokens are short-lived and automatically refreshed by the Firebase client SDK. Server-side revocation checks are not yet implemented; deleting/disabling a Firebase user may take until the current ID token expires to stop access. The current Worker still requires the operator's Cloudflare deployment credentials. A Memoh HTTPS API endpoint and encryption key are needed only for the optional Memoh bridge.


## Cloud agent runtime

The authenticated Worker exposes a first cloud-agent chat endpoint when the Workers AI binding is enabled:

- `POST /agent/chat` — one assistant turn (JSON body `{"message":"..."}`); requires verified Firebase identity on the explicit `FIREBASE_ALLOWED_EMAILS` allowlist, or a configured Cloudflare Access identity. Enforces a per-user request limit and saves the last 40 user/assistant messages inside that user's Durable Object.
- `GET /agent/history` — retrieve the current user's private cloud-agent chat history.
- Internal Durable Object routes retain up to 100 private notes and rate-limit state. Notes are saved only when the assistant invokes the explicit save-note tool; the model is instructed not to save without a user request.
- Workers AI uses `@cf/zai-org/glm-4.7-flash` via the `AI` binding. Cloudflare's free daily inference allowance is subject to account limits; when quota is exhausted, requests may fail until the allowance resets. No paid upgrade is required by this configuration.
- Read-only tools: public web search and HTTPS page reading. The runtime rejects non-HTTPS, localhost, and obvious private-network destinations; external writes, purchases, email sending, and arbitrary device actions are not enabled.
- Approval-gated tool: create a task draft in the user's approval queue. Creating a draft does not execute it; execution still requires the existing approval flow.

This is an initial cloud chat runtime, not yet a full autonomous background agent. Browser automation, external app integrations, email, file operations, long-running jobs, and background execution remain unimplemented. Review Cloudflare's current Workers AI model availability and account quota before production use.


## Cloud AI agent

The Worker uses Cloudflare Workers AI through the `AI` binding and the free-tier `@cf/zai-org/glm-4.7-flash` model. The authenticated `POST /agent/chat` and `GET /agent/history` routes keep a bounded chat history in the user's isolated Durable Object. The runtime exposes only public web search/page reading, explicitly requested private-note storage, and approval-gated task draft creation. It does not send email or write to third-party services. See [`docs/CLOUD-AGENT.md`](../docs/CLOUD-AGENT.md) for free limits and capabilities.


## Action approval expiry validation

Typed action proposals and their approvals must use canonical UTC timestamps in the exact JavaScript ISO form produced by `Date.prototype.toISOString()` (for example, `2026-12-23T20:00:00.000Z`). Ambiguous local-time and non-canonical date strings are rejected. The execution-policy check also fails closed if its supplied clock value is not a finite millisecond timestamp. This pure validation is defense in depth; the future executor must still consume approval atomically with its durable claim before any external side effect.
