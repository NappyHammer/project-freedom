# Production implementation backlog

This is the engineering contract for the six production workstreams. It distinguishes repository work from infrastructure and account-dependent validation that cannot be marked complete until provisioned and tested.

## 1. Secure Memoh bridge

**Current state:** secure mode uses Cloudflare Access as the identity layer. Login credentials are sent only to the operator-configured HTTPS Memoh host; the resulting bearer token is AES-256-GCM encrypted in the verified Access user's Durable Object. Typed REST operations and live chat WebSockets are proxied server-side. WebSocket tickets are encrypted, single-use, short-lived, rate-limited, bound to the selected bot and exact encrypted credential version, and consumed transactionally. The pinned Memoh v1.0.3 JWT middleware accepts the upstream Authorization header, so the provider token never enters the browser, WebSocket URL, or subprotocol. Proactive token refresh is implemented. The direct-browser mode remains development-only. Still outstanding: upstream revocation, live staging validation, and review of real infrastructure logs.

**Implementation contract**
- Put a Freedom API/BFF between the PWA and Memoh. The PWA receives only an opaque, short-lived Freedom session cookie (HttpOnly, Secure, SameSite=Lax or stricter); never return Memoh credentials or bearer tokens to JavaScript.
- Authenticate the user at the bridge using a supported identity flow. Do not store a user's Memoh password. If upstream Memoh cannot mint/revoke scoped tokens or support a safe server-side session, document that incompatibility rather than inventing a password proxy.
- Store Memoh credentials encrypted server-side, keyed by immutable Freedom user ID. Encryption keys and service credentials belong in platform secret storage, not source, committed Worker variables, browser storage, or logs.
- Expose explicit, typed routes for required bot/session/chat/connector operations. Do not expose a generic URL fetch, arbitrary path proxy, or Connect-It administration API.
- [x] Require a valid upstream `expires_at` on login; refresh the JWT server-side when it is within two minutes of expiry; encrypt and store the replacement token/expiry; clear and audit the Freedom session if refresh returns 401.
- [ ] Upstream logout/revocation is not available in the pinned Memoh v1.0.3 `AuthHandler` (it registers login and refresh only). Freedom disconnect deletes its encrypted copy but cannot invalidate the stateless upstream JWT before its expiry; resolve through an upstream revocation capability or a suitably short configured JWT lifetime.
- Enforce session expiry/revocation, CSRF protection for cookie-authenticated mutations, strict configured origins, rate limits, response-size limits, and redaction of Authorization, cookies, OAuth codes, and query strings from logs.
- [x] Confirm the pinned Memoh v1.0.3 JWT middleware accepts `Authorization: Bearer` and the WebSocket handler runs behind that middleware; the secure Worker adapter uses the header.
- Connector authorization must remain in the Memoh Apps/Connect-It OAuth lifecycle. Provider credentials and the Connect-It service token must never transit the PWA.

**Acceptance tests:** cross-user session isolation; expired/revoked session; CSRF rejection; origin rejection; redirect rejection; credential redaction; no provider token in browser-visible responses, URLs, WebSocket subprotocols, or logs; connector operations scoped to the owning user and bot. Current mocked Worker tests cover Access identity, ticket expiry/replay/bot/origin/session-generation binding, upstream Authorization-header use, bidirectional socket relay, proactive Memoh JWT refresh, and clearing/auditing a session when refresh returns 401. Still required: live staging validation, review of actual Cloudflare/Memoh/reverse-proxy log configuration, live refresh/revocation behavior, and iPhone handshake/reconnect testing.

## 2. Multi-user isolation

**Current state:** the Worker verifies Cloudflare Access RS256 JWTs and derives a per-user Durable Object namespace from the verified immutable subject. Tasks, idempotency records, action proposals/approvals, audit events, and encrypted Memoh sessions are partitioned by user. Cross-user list/ID access and idempotency collisions are covered by regression tests. The legacy shared-token mode is disabled by default and explicitly single-user only. Still outstanding: per-user quotas, complete cross-product data export/deletion, and live Access/iPhone validation.

- [x] Use Cloudflare Access as the task/API identity provider; verify RS256 signature, issuer, audience, expiry, not-before, and subject. Shared-token prototype mode is disabled by default.
- [x] Derive user namespace only from the verified Access subject; never trust request JSON, query parameters, or client identity headers.
- [x] Partition task, action, idempotency, audit, and encrypted Memoh session data by the verified user's Durable Object namespace.
- [x] Enforce per-user ownership for task/action reads and mutations, including internal claim/complete/fail and public approve/cancel; cross-user guessed IDs return not found.
- [x] Scope task idempotency records to the per-user namespace and keep creation transactional under concurrent retries.
- [x] Add Access-only account data deletion and server-data export. Deletion clears the user's Worker Durable Object, including task/action/audit state and encrypted Memoh session; export includes all retained server records and excludes provider tokens.
- [x] Add per-user creation limits: 20 task creations/minute, 20 action proposals/minute, five Memoh login attempts/15 minutes, and 30 WebSocket tickets/minute.
- [ ] Add broader API read/request quotas, provider-specific quotas, and abuse monitoring.
- [ ] Extend export/deletion to local browser chat/notes, Memoh chat history, and any future external integration data. Those stores are not currently exported/deleted by the Worker endpoint.
- [ ] Run live two-user Cloudflare Access and iPhone tests; CI uses signed test JWTs and in-memory Durable Object mocks.

**Acceptance tests:** two users cannot list, read, approve, cancel, claim, renew, or complete each other's tasks; cross-user idempotency keys do not collide; guessed IDs return indistinguishable not-found responses; account deletion removes or cryptographically renders inaccessible all user-owned data.

## 3. Autonomous planner and executor

**Current state:** the on-device WebLLM model can draft up to eight typed action proposals from a user objective; it has no tools or network access during planning. Proposals are validated and stored in the user's per-user namespace, then reviewed in the Approvals panel. The server binds approval to an immutable proposal digest, requires explicit confirmation for consequential actions, supports cancellation before claim, and has internal-only single-use transactional claim/lease/complete/fail primitives. The Durable Object alarm consumes approved claims for the narrowly allowlisted read-only `web.search` and `web.open` adapters. The separate background text-task runner can perform read-only research and writing. There is no general cloud planner, sandboxed general-purpose executor, or consequential third-party side-effect implementation; email, file-provider, purchase, publishing, and account-change actions remain unavailable.

- Keep Memoh as the single agent runtime. Build a durable task adapter around its supported APIs rather than adding a second general-purpose orchestrator.
- Separate planner, policy engine, and executor. The planner proposes typed actions; it never directly invokes tools.
- Represent each proposed action with a stable action ID, tool name, exact target, canonical parameters, requested scopes, risk class, and expiry.
- Approval must be single-use and bound to a cryptographic digest of that exact action/target/parameters. Re-check approval, ownership, expiry, cancellation state, tool scopes, and policy immediately before execution.
- A change to any parameter invalidates approval. Never treat approval of a broad task description as approval for all downstream actions.
- Execute in isolated workers with bounded time, memory, retries, network egress, and tool permissions. Do not provide arbitrary shell, host filesystem, Docker socket, or unrestricted network access.
- Persist task progress, tool outputs, retries, cancellation, and audit events independently of the phone being open. Use leases, heartbeats, idempotency, dead-letter state, and recovery.
- Require approval for outbound messages, purchases, payments, publishing, deleting/modifying files, account/security changes, or any other consequential action. Read-only actions can be policy-allowed only within explicit scopes.

**Acceptance tests:** forged/stale/replayed approval rejected; parameter mutation invalidates approval; cancellation interrupts or prevents subsequent actions; duplicate retries do not duplicate external effects; expired leases cannot commit; every action has an auditable actor, approval, scope, and result.

## 4. Real integrations

**Current state:** the secure Memoh bridge proxies bot discovery, chat session listing/creation, message history, and connector list/enable/disable/reauthorize/disconnect operations. Provider OAuth remains in the Memoh Apps/Connect-It lifecycle; Freedom does not collect provider credentials. These connector routes are mocked in CI but have not been exercised against a live Memoh/Connect-It deployment.
- First integration boundary: Memoh Apps + Connect-It. Verify the exact pinned Memoh/Connect-It API and supported deployment before enabling a provider.
- Add web research as read-only first, with source URLs and retrieval timestamps. Restrict network destinations and block private/link-local metadata ranges.
- Add files as list/read first, with explicit folder scopes. Add create/update only with preview and approval; delete requires a separate confirmation.
- Add email as search/read, then draft. Sending must be a separate, explicit approval bound to recipients, subject, body, and attachments.
- Image generation is a distinct capability; pass only the user-approved prompt/reference assets and clearly surface the generated result.
- Device actions must use supported iOS APIs, Shortcuts/App Intents, or user-granted integrations. A PWA cannot silently control arbitrary apps or read their private data.
- Each integration needs least-privilege scopes, credential revocation, error handling, rate limits, redaction, and contract tests.

**Acceptance tests:** provider credentials never appear in browser storage or logs; read scopes cannot write; send/delete operations require exact approval; revocation blocks the next request; untrusted tool output is treated as data, not instructions.

## 5. Real iPhone and end-to-end validation

**Current state:** browser syntax, Worker unit/contract tests, and non-deploying Wrangler validation pass in CI. The Worker deployment and public `/health` smoke test also succeeded for main revision `33e38c9` on 2026-12-25. That verifies deployment and configured per-user authentication mode, not a real user sign-in or provider operation. No physical iPhone acceptance, live Memoh login, or real connector OAuth test has been performed. A desktop CI/deployment pass is not an iPhone or live-provider test. The manual checklist must be run on actual supported devices before a production claim.

- Verify Add to Home Screen, standalone launch, icons/manifest, safe areas, keyboard behavior, VoiceOver labels, focus order, and touch target sizes.
- Verify service-worker update and recovery from stale caches; offline shell behavior; reconnect after sleep/network changes; session expiry and sign-out.
- Test WebGPU adapter/model compatibility, memory pressure, model download interruption/resume, generation, stop, unload, and fallback on the actual target iPhone/iOS version. Record device model, iOS build, browser/PWA mode, selected model, and observed memory/errors.
- Run live Memoh sign-in, bot/session/chat, approval, user-input, cancellation, connector refresh, reauthorization, and disconnect tests against a non-production test account.
- Run cross-user authorization, CSRF, token-leakage, and approval-bypass tests against staging.

**Acceptance evidence:** dated test report, device/browser matrix, redacted logs, screenshots/video where useful, and passing live integration results. Never infer success from source-contract tests.

## 6. Deployment and operations

**Current state:** the Worker has been deployed to the existing Cloudflare Workers Free service, and the main-branch deployment workflow's health smoke test passed on 2026-12-25. The deployment workflow is now manual-only so future merges cannot publish backend changes without an explicit workflow dispatch. The successful health check does not prove physical-device or authenticated provider workflows. Maintain separate staging and production accounts/projects; set exact origins and secrets only in provider secret storage, never in source or client config. Live Access/Firebase sign-in and live Memoh/Connect-It provider operations remain unverified.
- Keep deployment manual and gated until all security and live-device acceptance tests pass.
- Provision separate staging and production accounts/projects. Set the exact HTTPS PWA origin and secrets using the provider's secret manager; never commit credentials or put them in client config.
- Require separate secrets for session signing/encryption, Memoh server-to-server auth, Connect-It, and provider integrations. Rotate and revoke credentials with a documented runbook.
- Configure production observability with sensitive-field redaction, alerting, backups/retention, rate limits, abuse controls, and incident response.
- Pin runtime/dependency versions, scan dependencies and upstream advisories, review AGPL-3.0 obligations for Memoh, and document commercial-license requirements for optional services.
- CI must run syntax, unit, contract, security, and non-deploying build checks. Production deployment requires explicit human approval and a known tested commit SHA.
- Roll out to private staging first, then a limited production pilot with a rollback procedure.

**Remaining release blockers:** physical-iPhone acceptance, live Firebase/Cloudflare Access sign-in, live Memoh/Connect-It and provider OAuth tests, production log-redaction review, a separate tested staging environment, and an explicit release authorization before manually dispatching a production deployment.

## Repository safeguards already in place

- Task approval is now cryptographically bound to the exact task title/details payload. The Worker checks the digest again when a task is claimed and fails closed if the payload changed. This is an integrity guard for the current task record, not a substitute for per-action approval in the future planner/executor.
- The task/Memoh/action data stores now have Access-subject per-user isolation, but the whole product is not yet production-ready; quotas, full export/deletion, live Access validation, and external integrations remain incomplete.
- Approved text tasks run through the Durable Object alarm executor when the page is closed; typed action proposals have a separate lease-backed executor limited to read-only web search and public page reading. There is no general-purpose sandboxed executor or consequential third-party side-effect adapter.
- Protected Worker routes now require `FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE=true`; the default is HTTP 503. This opt-in is for isolated testing only and does not make the service multi-user or production-safe.
- The Worker deployment was subsequently verified by the automated main-branch workflow and a public `/health` smoke test on 2026-12-25. The deployment workflow is manual-only going forward. This does not establish live sign-in, physical-device acceptance, or provider OAuth readiness.

## Action policy and read-only web executor

- `backend/src/action-policy.js` now defines a strict JSON action-proposal contract, a fixed initial tool allowlist, canonical SHA-256 digests over owner/action/tool/target/parameters/scopes/risk/expiry, and a fail-closed pre-execution approval check.
- Consequential tools (for example, sending email, writing/deleting files, purchases, payments, publishing, and account changes) require an explicit confirmation bit in addition to a matching approval digest.
- The policy rejects unknown tools, unknown proposal fields, non-JSON parameter values, expired approvals/actions, owner/action mismatches, missing scopes, replayed approvals marked used, and any change to signed parameters.
- The policy is connected to a narrow Durable Object executor for approved public web search and HTTPS page reading. The claim consumes approval and creates a lease transactionally before the adapter runs. Email, file-provider, messaging, purchase, payment, publishing, and account-change adapters remain unavailable; their proposals are not executable.
- The current task-queue digest is now bound to the task ID as well as its title/details. Approval digests are kept server-side and omitted from public task API responses.



## Per-user task API authentication option

- The Worker now supports Cloudflare Access JWT verification using `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. It verifies RS256 signatures against the team's Access JWKS, checks issuer/audience/subject/expiry/not-before, refreshes once for an unknown key ID, and fails closed on invalid assertions.
- In Access mode, the verified immutable Access subject is hashed into a per-user Durable Object namespace. Task lists, task IDs, and idempotency records are therefore isolated between authenticated Access users.
- The task PWA has a separate Cloudflare Access mode that sends browser credentials and omits the shared bearer token. CORS allows credentials only for the exact configured `FREEDOM_APP_ORIGIN`.
- Configure a Cloudflare Access self-hosted application for the API hostname and restrict it to intended users. Set the exact team domain (hostname only), the app's audience tag, and the exact PWA origin in Worker configuration. Use a same-site custom domain for the PWA/API where possible; cross-site cookie restrictions and Access preflight behavior must be tested on the target iPhone.
- Do not enable the prototype flag in Access mode. If only one of the two Access settings is present, protected routes return 503. If both are present, the Worker ignores the prototype bearer token and requires a valid Access JWT.
- This isolates the **task API only**. It does not yet authenticate Memoh, provide a Freedom-wide account/session system, add per-user quotas/deletion/audit retention, or make task execution cloud-durable. Live Cloudflare Access setup and end-to-end browser/iPhone validation remain outstanding.


- Added an Access-only `DELETE /account/data` route that clears the current user's Durable Object storage. It is unavailable in shared-token prototype mode; regression coverage verifies deleting one user's records does not affect another user's tasks or idempotency records. This covers the current task store only, not Memoh/provider data or account deletion across the whole product.


## Memoh credential bridge progress

- Implemented an Access-only `POST /memoh/session` bootstrap. The upstream Memoh API base URL is an operator-configured HTTPS Worker variable; clients cannot supply an upstream URL, preventing this route from becoming an arbitrary SSRF proxy.
- The Worker forwards the submitted username/password only to that configured Memoh host's `/auth/login` endpoint, rejects redirects, omits ambient credentials, and never returns the Memoh access token to the browser.
- The returned access token is encrypted using AES-256-GCM with a random nonce and per-Access-user associated data before it is stored in that user's Durable Object. Only the encrypted envelope is persisted. Login attempts are capped at five per user per 15 minutes.
- `GET /memoh/session` returns connection status only; `DELETE /memoh/session` deletes the encrypted session. The existing Access-only `DELETE /account/data` clears the entire user's Durable Object, including the Memoh envelope.
- Deployment workflow now requires `MEMOH_API_BASE_URL` and a canonical base64 `FREEDOM_ENCRYPTION_KEY` secret and provisions the encryption key to the Worker. No secret has been added to GitHub and no deployment has occurred.
- The PWA now obtains a 30-second, single-use encrypted ticket from the Access-authenticated Worker and passes it only as a WebSocket subprotocol. The Worker consumes the ticket nonce transactionally, decrypts the user's Memoh credential, and opens the upstream WebSocket with an Authorization header. Remaining: live Memoh contract tests, upstream token revocation (or an operator-verified short JWT lifetime), and full user data export/deletion beyond the current task/Memoh session DO.


## Memoh server-side REST bridge progress

- The Access-only login bridge now validates the operator-configured HTTPS Memoh API base URL, rate-limits login attempts per Access user, forwards the password only for the login request, encrypts the returned bearer token with AES-256-GCM using the user's hashed namespace as associated data, and stores only the envelope in that user's Durable Object.
- Typed REST proxy routes now cover bot discovery, chat-session listing/creation, conversation history, connected-service listing, enable/disable, disconnect, and reauthorization. Upstream calls use the server-held bearer token in the Authorization header, omit cookies, reject redirects, disable caching, and bound response sizes. The PWA secure mode routes these operations through the Worker and never stores the Memoh token.
- Secure live chat is now routed through the Worker with a short-lived single-use encrypted ticket and upstream Authorization header. Direct browser mode remains development-only. The upstream Memoh server and the user's reverse-proxy log redaction still need live validation.
- Disconnect deletes Freedom's encrypted token but does not revoke it at Memoh; account deletion also clears the stored token and task state. Upstream token revocation and a complete account deletion lifecycle remain required.
- This bridge is not yet live-tested against the user's Memoh server, and the Cloudflare Access application, secrets, and production origin have not been provisioned.


## Server-enforced action approval queue progress

- Added Access-scoped `GET /actions`, `POST /actions`, and `POST /actions/:id/approve` routes. The server generates the action ID and derives its owner from the verified Access identity; clients cannot supply another user ID.
- Action proposals use the strict allowlist/schema in `action-policy.js`, must expire within 24 hours, and are stored separately from mutable execution state so the approved payload remains immutable.
- Approval binds a canonical SHA-256 digest to the exact action, owner, target, parameters, scopes, and expiry. Consequential actions are rejected unless the approval request includes `explicitConfirmation: true`.
- The Durable Object has internal-only claim/complete/fail operations. Claim checks owner, digest, scopes, action/approval expiry, explicit confirmation, and replay state, then consumes approval and creates a short execution lease in one storage transaction. Claim/complete/fail are not exposed through the public Worker API.
- Regression coverage verifies approval confirmation, exact proposal binding, one-time claim/replay rejection, lease-bound completion, public redaction of internal owner/lease fields, and an audit trail for proposal/approval/claim/completion that omits proposal parameters and recipient data.
- Hardened proposal validation to reject prototype-sensitive JSON keys, control characters in targets, duplicate scopes, and scopes that do not match the allowlisted tool.
- The read-only web executor is connected for `web.search` and `web.open`. The Worker health response now reports `readOnlyActionExecutorConfigured: true` and `externalSideEffectExecutorConfigured: false`; the legacy `executorConfigured: false` field continues to mean no consequential side-effect executor is enabled. Email, file-provider, messaging, purchase, payment, publishing, and account-change actions cannot execute.


## Per-user audit trail

- Durable Object transactions now record task creation/approval/claim/completion/failure and action proposal/approval/claim/completion/failure events.
- The server-side Memoh bridge records account connect/disconnect and successful session/connector REST mutations. These external-provider events are best-effort post-success records; they are not transactionally atomic with the upstream provider.
- `GET /audit` exposes only the current user's last 100 events. Retention is capped at 90 days and 2,000 events per user. Event records contain event type, entity ID, status, and timestamp only; no message bodies, task details, passwords, or bearer tokens.
- The Approvals panel now has a safe text-only recent activity view. Access-only account data deletion clears the audit history along with the user's task/action/Memoh session storage.
- This is an application audit trail, not tamper-proof external logging. Production still needs external immutable log retention, alerting, and incident-response integration.


## Per-user metadata audit log progress

- Added Access-authenticated `GET /audit` and per-user Durable Object audit storage. Task creation, approval, claim, completion, failure, cancellation, and action proposal/approval/claim/completion events are appended in the same Durable Object transaction as the corresponding state transition.
- Added metadata-only Memoh lifecycle events for session creation and connector enable/disable/disconnect/reauthorization. These are appended after the upstream operation succeeds; the upstream operation is not falsely reported as failed if audit append itself fails.
- Audit records contain event type, entity type/ID, status, and timestamp only; they do not contain task titles/details, message content, passwords, or provider tokens. Retention is bounded to 90 days and 2,000 events per user; the API returns the newest 100.
- Account-data deletion clears the user's audit events together with tasks, actions, idempotency records, and encrypted Memoh session.
- Remaining: decide export/retention policy, provide a user export path, make audit storage tamper-evident/externally durable if required, and verify that every sensitive state transition across the full product emits an event. This is not a compliance-grade audit log.


- Added a cancellation path for proposals that are still awaiting approval or approved-but-unclaimed. Cancellation and approval revocation are committed in one Durable Object transaction; an internal executor claim after cancellation is rejected. The PWA now shows typed action proposals, their targets/parameters, explicit confirmation for consequential approvals, and a cancel button. It clearly states that approval does not execute the action because the executor is not yet connected.


## Per-user data portability and deletion

- Added Access-only `GET /account/export` and an iPhone-friendly **Export my data** control. The JSON export contains the current user's latest 100 tasks, actions, audit events, and Memoh connection metadata.
- Export responses omit provider passwords, Memoh bearer tokens, encrypted credential envelopes, internal lease tokens, and approval digests.
- Clarified `DELETE /account/data`: it deletes the user's entire Project Freedom Durable Object state, including the saved encrypted Memoh session, tasks, actions, idempotency records, and audit events. It does not delete the upstream Memoh account or revoke third-party provider credentials.
- Remaining: a complete export/erasure lifecycle for data held by Memoh, Connect-It, external providers, and any future storage services; live iPhone download behavior also needs validation.
