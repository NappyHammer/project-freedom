# Integration architecture and delivery plan

## Objective

Deliver Project Freedom as an iPhone-first personal assistant while reusing mature services instead of rebuilding agent orchestration, connectors, browser automation, and workflow scheduling.

This is an implementation plan for the current repository state. It does not claim that external projects have been installed, deployed, or tested against a live account.

## Decisions

### 1. Memoh remains the single agent runtime

Use Memoh for bot orchestration, conversations, memory, and MCP tool execution. Do not add a second general-purpose agent framework unless a tested capability gap remains.

The PWA now has a secure server-side bridge mode for Access-authenticated users. Credentials are sent only to a server-configured HTTPS Memoh host; the returned token is AES-256-GCM encrypted with per-user context in the user's Durable Object. The browser never receives the token. Typed REST routes proxy bot discovery, chat-session listing/creation, message history, and connected-service management. Secure mode relays live chat through a 30-second, single-use encrypted ticket in the WebSocket subprotocol; the Worker consumes the ticket and authenticates upstream with an Authorization header, supported by the pinned Memoh handler. The Memoh bearer token is never placed in the browser URL. Direct browser mode remains development-only.

### 2. Connect-It is the first integration to validate

Memoh's connector documentation describes Connect-It as a companion service. Third-party credentials are held by Connect-It; Memoh retains connection-to-bot bindings and tool metadata. The connector endpoint and server-to-server API token are configured on the Memoh server.

Implementation sequence:
1. Confirm the exact Connect-It source repository, supported release, API contract, deployment requirements, license, and security posture from the pinned Memoh release.
2. Deploy it only in the same trusted server network as Memoh; do not expose its internal API publicly.
3. Keep its service token in server-side secret storage only.
4. Have Freedom's backend mediate authenticated user sessions and narrowly scoped operations; never proxy arbitrary connector administration calls.
5. Verify tenant/user and bot isolation before enabling any user account connections.
6. Add integration tests for authorization, credential non-disclosure, revocation, and error handling.

The pinned Memoh v1.0.3 source exposes bot-scoped connector management through Memoh's own authenticated API: `GET /bots/{bot_id}/connectors`, `PATCH /bots/{bot_id}/connectors/{connection_id}`, `DELETE /bots/{bot_id}/connectors/{connection_id}`, and `POST /bots/{bot_id}/connectors/{connection_id}/reauth`. New connector authorization belongs to the Apps lifecycle under `/bots/{bot_id}/apps/{installation_id}/connectors/{connector_type}/oauth` or `/api-key`. Freedom should call these Memoh routes with the user's authenticated session; the Connect-It server-to-server token and provider credentials must never be sent to the PWA. The current PR adds list/enable/disable/reauthorize/disconnect controls for existing bot bindings; app installation remains in Memoh's Apps interface.

Do not build a parallel credential vault unless Connect-It fails a documented requirement.

### 3. Browser automation: evaluate agent-browser behind a server tool adapter

Use a server-side browser worker, not browser automation inside the iPhone PWA. The worker must run in an isolated container with:
- per-task disposable browser context;
- explicit allowlisted domains and network egress restrictions;
- no access to host filesystem or Docker socket;
- narrowly scoped credentials supplied at runtime;
- audit events for navigation, downloads, and form submissions;
- explicit approval for sending messages, purchases, deleting data, changing account settings, or publishing.

Start read-only (search, navigate, extract). Do not enable unrestricted shell or arbitrary network access.

### 4. Workflow automation: defer n8n until licensing and deployment fit are confirmed

n8n's Sustainable Use License permits personal/internal use cases but restricts offering workflow creation/configuration to external end users and hosting it as a service without a commercial license. For this personal assistant, it may be viable as a private, self-hosted automation backend, but confirm the exact use case and license before adoption. Prefer native Memoh schedules/MCP where they already satisfy the need.

### 5. Coding automation: borrow LoopForge patterns before installing LoopForge

LoopForge is a self-hosted coding-agent delivery workspace with Docker sandboxes, reusable workflows, independent roles, test steps, and human approval gates. It requires an executor CLI and model credentials for real coding work; it is not a free background coding engine by itself.

For this repository, first implement the same repeatable pipeline with existing GitHub Actions:
- plan/change scope;
- syntax, unit, and integration tests;
- independent review checklist;
- artifact and workflow-run evidence;
- human approval before merge/deploy.

Only install LoopForge if a trusted Docker host and authorized coding-agent executor are available. Do not add paid model usage or expose GitHub credentials to an untrusted sandbox.

## Production topology

- iPhone PWA: UI only; no long-lived provider credentials.
- Freedom API: authenticates the user, applies authorization and approval policy, issues short-lived scoped sessions, and records audit events.
- Memoh: primary agent runtime.
- Connect-It: third-party credential and connector service on a private network.
- Browser worker: isolated, disposable execution environment with constrained network access.
- Durable task queue: stores task state, retries, leases, and idempotency keys. An approval is bound to an exact action, parameters, target, and expiry; re-check immediately before execution.
- Notification channel: optional push/email notifications after explicit setup and permissions.

The existing Cloudflare Worker is only a task-record/heartbeat scaffold. It has no model planner or executor and approval currently only changes task status. Do not represent it as an autonomous executor.

## Delivery gates

### Gate A — secure bridge
- Establish supported Memoh authentication/session API.
- [x] Add Access-only login bootstrap to a single operator-configured HTTPS Memoh host; encrypt the resulting token with AES-256-GCM and per-user associated data before storage. Login attempts are capped at five per user per 15 minutes. The token is never returned to the PWA.
- [x] Build authenticated server-side REST proxy routes for bot/session/history and connector operations; secure PWA mode uses these routes.
- [x] Keep the Memoh password out of storage and the bearer token out of browser storage, responses, and request URLs in secure mode.
- [x] Build the token-safe WebSocket bridge using the pinned Memoh handler's Authorization-header support, a short-lived encrypted ticket, and transactional single-use nonce consumption. Live deployment validation and reverse-proxy log review remain.
- [ ] Verify token revocation/expiry behavior and full disconnect lifecycle against a live Memoh server.
- [ ] Enforce per-user isolation, CSRF/origin protections, rate limits, and secret redaction across every proxied route.
- [ ] Add live contract tests against the pinned Memoh version.

### Gate B — useful tools
- Connect-It installed and verified in a private network.
- Add read-only web research and file retrieval first.
- Add email read/search before send; add draft before send; require approval for outbound messages.
- Add file listing/read before write/delete; require approval for destructive operations.
- Add browser worker with sandbox and domain restrictions.

### Gate C — reliable background execution
- Durable queue with lease/heartbeat, bounded retries, dead-letter state, and idempotent execution.
- Persist progress and results independent of the phone being open.
- Server-enforced approval gates, expiry, revocation, and audit trail.
- Notifications and a UI for task status, approvals, and recovery.

### Gate D — iPhone usability
- Test on actual supported iPhone/iOS versions.
- Verify PWA installation, offline shell, session expiry/reconnect, safe-area layouts, accessibility, and WebGPU fallback.
- Document iOS limitations: a PWA cannot silently control arbitrary apps or read private app data. Native APIs, Shortcuts/App Intents, and explicit permissions are required.

## Do not do

- Do not install overlapping agent runtimes just because they have a long feature list.
- Do not copy AGPL code into Freedom without reviewing source-distribution and network-use obligations.
- Do not adopt n8n for a multi-user end-user workflow builder without resolving its commercial license requirements.
- Do not expose Connect-It or Memoh internal service tokens to the PWA.
- Do not allow autonomous agents to bypass approvals, access arbitrary network destinations, or run unrestricted shell commands.
- Do not deploy or incur paid services without the required account setup and explicit authorization.

## Current state

- The secure Memoh REST and WebSocket bridges and server-enforced action approval queue exist on the open draft PR. Direct browser mode remains development-only; live deployment validation is outstanding.
- Connect-It, n8n, agent-browser, and LoopForge are evaluated candidates, not integrated dependencies.
- The Cloudflare task scaffold has per-user Access isolation, API validation, CORS, idempotency, encrypted Memoh session storage, and action approval/lease primitives. It still has no AI planner or side-effect executor.
- A successful syntax/unit test run does not replace live server, security, and real-device validation.
