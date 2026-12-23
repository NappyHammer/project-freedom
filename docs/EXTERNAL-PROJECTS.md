# Reuse and integration shortlist

This document records an initial architecture-fit review for Project Freedom. It is a shortlist, not an endorsement to install every project. Re-check the exact upstream commit, release activity, dependency tree, license, security advisories, and deployment requirements before importing code.

## Existing foundation: Memoh

**Decision: keep as the primary agent runtime; inspect its own subprojects before adding another runtime.**

Memoh already describes isolated agent workspaces, multi-user/multi-bot operation, long-term memory, and tool/MCP support. Its repository also identifies three reusable subprojects:

- **Connect It**: self-hosted connector gateway for storing SaaS credentials and exposing integrations through MCP. This is the first integration to evaluate for the production credential boundary; it may eliminate the need to build a custom credential vault and connector router.
- **Twilight AI**: provider-agnostic Go SDK with streaming, tool calling, MCP, and embeddings. Reuse only if Freedom needs a separate Go-side model gateway; avoid duplicating Memoh's existing runtime.
- **Memoh UI**: Vue component library/design system. Borrow interaction patterns or components only if the license and build/runtime compatibility permit; Freedom's current client is a small static PWA, so a wholesale frontend replacement is not justified.

**License note:** Memoh is AGPL-3.0. Review network-use and distribution obligations before copying or modifying its code or combining it into a distributed product. Prefer documented APIs or separately deployed services where that fits the architecture.

## Candidates worth adapting

| Project | Potential reuse | Fit / decision |
|---|---|---|
| [n8n](https://github.com/n8n-io/n8n) | Mature workflow engine, schedules, webhooks, and a broad catalog of service integrations | **High potential as an optional automation backend.** Do not embed its full UI/runtime in the iPhone PWA. Verify its Sustainable Use License and commercial/redistribution restrictions before adoption. |
| [Vercel agent-browser](https://github.com/vercel-labs/agent-browser) | Browser automation CLI with snapshots and actionable element references | **High potential for server-side browser work** if its runtime can be deployed alongside Memoh. It is not a way for a PWA to control arbitrary iPhone apps. Verify current supported platforms and license at the pinned revision. |
| [Tencent LoopForge](https://github.com/Tencent/LoopForge) | Reusable multi-agent coding workflows, sandboxed workspaces, scripts, and human approval gates | **Useful for the development pipeline**, not the end-user personal assistant runtime. Its repository describes MIT licensing. Could automate repeatable coding/test/review work for Freedom. |
| [Web Agent](https://github.com/nikola66/web-agent) | Browser-native workspaces, skills, local memory, scheduled jobs, and a PWA-like zero-install experience | **Study selectively.** Potential source of UI and browser-local memory patterns, but overlaps Memoh and needs a deeper iOS/WebContainer compatibility and security review before any code reuse. Its README states MIT licensing. |
| [OpenAgent](https://github.com/muhtalhakhan/open-agent) | Self-hosted tools, browser automation, files, MCP, background jobs, and approvals | **Watch / compare, do not add yet.** Its described feature set overlaps Memoh; public repository signals indicate a much smaller project, so maturity and maintenance need verification. README identifies MIT licensing. |
| [Thoth](https://github.com/tokwalabs/Thoth) | Personal knowledge graph, local-first memory, workflow scheduling, browser tools, and approval patterns | **Architecture reference only for now.** Desktop-focused and feature-overlapping; do not add a second agent runtime. Confirm exact license and maturity before borrowing code. |

## Recommended integration order

1. **Inspect and evaluate Memoh Connect It** for credential storage and MCP connector access. This directly addresses the current browser-token / WebSocket-query-token development-only limitation.
2. **Keep Memoh as the single agent runtime.** Avoid adding a second general-purpose orchestrator unless a measured capability gap remains.
3. **Evaluate n8n as a separate workflow service** for deterministic schedules, webhooks, and SaaS integrations. Keep consequential steps behind Freedom's approval policy.
4. **Evaluate agent-browser for server-side browser automation** behind a constrained tool adapter and isolated worker.
5. **Use LoopForge for repeatable development workflows** (tests, code review, release checks) if it can run in the available CI environment without introducing paid services.
6. **Borrow patterns, not whole runtimes,** from Web Agent, OpenAgent, and Thoth until compatibility, maintenance, license, and security reviews justify code reuse.

## Non-negotiable integration checks

- Pin dependencies to reviewed releases/commits; do not track floating branches in production.
- Record license and transitive-license obligations before copying, modifying, or redistributing code.
- Review security policy, recent commits/releases, open critical issues, and dependency vulnerabilities.
- Keep provider credentials server-side in a dedicated secret store; never expose them to browser JavaScript, URLs, logs, or the PWA bundle.
- Run browser/computer-use workers in isolated sandboxes with scoped credentials and explicit network/filesystem limits.
- Make approvals server-enforced, single-use, bound to an exact action and parameters, and checked again immediately before execution.
- Keep iPhone limitations explicit: a web app cannot silently control other apps or read their private data; use supported native APIs and user-granted permissions.
- Add contract/integration tests before enabling any external tool.

## Current implementation boundary

The existing Cloudflare Worker task scaffold does not yet run an AI planner or executor. The Memoh browser connection in the current draft PR is a development bootstrap, not a production credential boundary. No candidate in this shortlist has been installed, deployed, or granted access to user accounts by this document.


## Memoh WebSocket authentication contract (pinned source review)

The pinned Memoh source commit `cf00437571918804e736046597489c1fa6841f34` in `felinics/Memoh` configures JWT lookup with both `header:Authorization:Bearer` and the legacy `query:token` fallback in `internal/auth/jwt.go`. The server-side Freedom WebSocket bridge therefore sends the stored Memoh token only as an upstream `Authorization: Bearer` header; it does not put the provider token in the upstream URL. The browser receives only a 30-second encrypted, single-use, bot- and user-bound ticket in `Sec-WebSocket-Protocol`. The Worker consumes its nonce before connecting and selects only the public `freedom-chat-v1` subprotocol in the browser handshake.

The pinned source also sanitizes request URI logging by omitting query strings in its HTTP request logger. The secure bridge does not rely on this for the Memoh token because it does not send the token in a query parameter. A live deployment and any reverse-proxy/edge logging configuration still need verification before production use.
