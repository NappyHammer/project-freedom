# Memoh-to-Project-Freedom Integration Plan

## Decision

Use the upstream [Memoh](https://github.com/felinics/Memoh) project as the agent-runtime foundation, while keeping Project Freedom as the iPhone-first personal-assistant product and user experience.

Do not blindly paste the entire Memoh monorepo into the existing PWA. Memoh is a substantial Go/Vue monorepo with a Server service, Channel service, web management UI, PostgreSQL, Qdrant, and isolated workspace runtimes. Project Freedom now has a browser PWA, a deployed Cloudflare Worker/Durable Object backend, a SwiftUI native iOS foundation, and an optional secure Memoh bridge. A wholesale copy would add major infrastructure and operational requirements without creating a safe iPhone integration by itself.

## What to reuse from Memoh

Evaluate and integrate upstream components incrementally, pinned to a reviewed commit:

- **Agent runtime and orchestration:** Go server and agent-turn lifecycle.
- **Model-provider layer:** Twilight AI provider abstraction and streaming/tool-call support.
- **Memory:** Memoh's persistent memory architecture, with explicit user visibility and controls.
- **Tools:** MCP integration and Connect It gateway patterns for external services.
- **Workspaces:** isolated runtime design for browser, filesystem, and computer-use tools.
- **Automation:** scheduled tasks and heartbeat concepts, with durable state and observable execution.
- **Channel adapters:** only where they materially support the personal iPhone workflow.

Keep the Freedom PWA focused on chat, task inbox, approvals, settings, and status. Connect it to a supported, authenticated backend API. Do not embed Memoh credentials, session cookies, or private WebSocket assumptions in browser JavaScript.

## Required Project Freedom changes

1. **Identity and secure mobile connection**
   - Add a documented, supported API bridge between the PWA and the selected Memoh deployment.
   - Use short-lived, scoped credentials and server-side secret storage.
   - Never put provider keys or long-lived tokens in the public PWA bundle or repository.
2. **Planner/executor boundary**
   - Separate planning from tool execution.
   - Treat model output as an untrusted proposal, not authorization.
   - Validate every tool call server-side against an allowlist and the user's permission settings.
3. **Explicit approval**
   - Require approval immediately before each consequential external action.
   - Approval must be scoped to the exact action, target, and relevant parameters; expire when those change.
   - Deny by default if approval state or permission checks are unavailable.
   - Never allow an agent to grant itself permissions or approve its own actions.
4. **Persistent task lifecycle**
   - Persist queued, awaiting-approval, approved, running, completed, failed, and cancelled states.
   - Record timestamps, retries, idempotency keys, and an auditable result.
   - Make cancellation and duplicate-delivery behavior explicit.
5. **Personal assistant capabilities**
   - Add web search, image generation, email, files, calendar, and device workflows through separately permissioned tool adapters.
   - Start with read-only access where practical.
   - Keep sending messages, deleting or modifying user data, purchases, public posts, production changes, and account/security changes approval-gated.
6. **iPhone-first UX**
   - Keep the PWA installable and responsive.
   - Provide a task/approval inbox, execution history, clear connection state, and graceful offline behavior.
   - Use supported iOS APIs, Shortcuts, and App Intents where native integration is needed. A PWA cannot freely control other iPhone apps or access their private data.

## Incremental migration sequence

- [ ] Confirm the intended Memoh upstream revision and review its local AGENTS.md guidance for every source area touched.
- [ ] Complete a license/compliance review before copying or modifying upstream source.
- [x] Implement a thin authenticated backend adapter and contract tests; do not expose Memoh internals to the PWA. The existing Worker bridge supports per-user token encryption, typed REST operations, and one-time-ticket WebSocket relay.
- [ ] Validate the existing Memoh bridge against the intended live Memoh deployment and a real iPhone; its Worker health check alone does not prove upstream Memoh connectivity.
- [ ] Verify live chat/session streaming and reconnect behavior through the supported interface.
- [ ] Add task synchronization and the Freedom approval gate.
- [ ] Port model-provider, memory, MCP, and workspace capabilities behind explicit permission checks.
- [ ] Add mobile task inbox and approval UX, then test on a real iPhone.
- [ ] Retire the Cloudflare task scaffold only after equivalent durable task behavior is deployed, tested, and documented.

## Licensing and provenance gate

The upstream Memoh repository declares **GNU Affero General Public License v3.0 (AGPL-3.0)**. Before copying or adapting its source, preserve required copyright and license notices and determine how the corresponding-source obligations apply to any modified network service or distributed build. Keep a record of the exact upstream commit and every copied/modified path. Do not remove notices or assume that a private/public repository choice alone resolves compliance. Obtain qualified legal advice if the intended distribution or hosting model is unclear.

## Current verified baseline

- Project Freedom has an iPhone-first PWA with browser-local WebLLM inference, a deployed Cloudflare Worker/Durable Object backend, and a native SwiftUI app foundation. The native app's unsigned iOS Simulator build and physical-device acceptance test remain unverified.
- The Worker supports authenticated cloud chat, private per-user data, read-only web tools, and approval-gated background text research/writing tasks. The approval framework does not currently execute third-party email, file, calendar, purchase, or posting side effects.
- The Worker includes a secure Memoh REST/WebSocket bridge, but live upstream Memoh and iPhone end-to-end verification remain outstanding. The direct browser token flow is development-only.
- The autonomous code-candidate runner is implemented with OIDC-bound isolated validation and reviewable PR creation; a real authenticated app-submitted candidate through final in-app status remains unverified.
- The upstream Memoh repository is a Go/Vue monorepo and declares AGPL-3.0. A pinned upstream source submodule is proposed separately and remains unmerged pending license/provenance review and runtime evaluation.
- The Cloudflare Worker and GitHub Pages deployments are already live and their latest deployment workflows have passed. This migration plan does not authorize additional deployment, paid services, credential changes, or third-party merges.

## Completion standard

Do not mark a capability complete based only on code presence. Require automated tests, a successful CI run, and an end-to-end verification of the affected mobile/API flow. Report environmental or account blockers explicitly.
