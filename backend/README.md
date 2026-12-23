# Background agent service

This service is the first cloud foundation for Project Freedom. It is a task-record service with a foreground local-model runner; it is not yet a cloud autonomous agent.

## Current capabilities

- Cloudflare Worker entry point and Durable Object-backed task records.
- Task creation/listing, approval/cancellation, five-minute execution leases, lease renewal/recovery, and bounded text result storage.
- Strict JSON validation, streamed 16 KB body limit, exact-origin CORS, no-store responses, and transactional idempotency keys.
- Approval digests bound to task ID, title, and details. The digest stays server-side and is checked again before a claim; a changed task requires fresh approval.
- A local-device runner can execute approved text-only tasks with the already-loaded model while the page stays foregrounded. It cannot browse, use email/files, or perform external actions.
- A separate action-policy module defines a strict typed proposal allowlist, canonical action digests, expiry/owner/scope checks, and explicit confirmation for consequential actions. It is not yet connected to Memoh or a live executor.

## Authentication modes

### Cloudflare Access mode (per-user task isolation)

The Worker verifies the Cloudflare Access JWT in the `Cf-Access-Jwt-Assertion` request header using the configured Access team's JWKS. It checks RS256 signature, issuer, audience, subject, expiry, and not-before. The verified subject is hashed into a per-user Durable Object namespace, isolating task lists and idempotency records between Access identities.

Configure these non-secret Worker variables:

- `FREEDOM_APP_ORIGIN`: exact HTTPS origin of the PWA, no path or trailing slash.
- `CF_ACCESS_TEAM_DOMAIN`: hostname only, for example `your-team.cloudflareaccess.com`.
- `CF_ACCESS_AUD`: the audience tag for the Cloudflare Access application protecting the API hostname.

In Cloudflare Zero Trust, create a self-hosted Access application for the API hostname and require identity for every protected route. Apply an allow policy only to the intended users. The API must receive Cloudflare's verified `Cf-Access-Jwt-Assertion` header. Use a same-site custom domain for the PWA and API where possible; Safari cross-site cookie restrictions and Access preflight behavior must be validated on the actual iPhone.

In the PWA task panel, enable **Use Cloudflare Access sign-in**. It sends browser credentials and does not send a shared bearer token. CORS credentials are allowed only for the exact `FREEDOM_APP_ORIGIN`.

This is a per-user isolation option for the task API only. It does not authenticate the separate Memoh browser connection, provide Freedom-wide identity, implement user quotas/deletion/audit retention, or create a durable cloud executor. Do not describe the whole app as multi-user production-ready.

### Shared-token prototype mode (isolated testing only)

The legacy shared bearer token and single global Durable Object are disabled by default. To use this mode for isolated development only, explicitly set Worker variable `FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE=true` and secret `FREEDOM_API_TOKEN`. Every client using that token shares the same task data. Never expose this mode to multiple users or the public internet.

If either Cloudflare Access setting is supplied without the other, protected routes fail with HTTP 503. If both are configured, Access mode takes precedence and the prototype token is ignored.

## Local development and tests

Use Node.js 22 or newer.

- `npm test` — browser syntax checks and Node regression suite.
- `npm run worker:dev` — local Wrangler development server.
- `npm run worker:deploy` — direct Wrangler deploy command; do not use until the deployment prerequisites and authorization are satisfied.

The tests cover task validation, digest binding/redaction, approval and lease transitions, CORS, Access JWT signature/claim validation, and cross-user task/idempotency isolation using signed test tokens.

## Manual deployment workflow

The GitHub Actions workflow is manual only. It now requires:

- Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- Repository variables: `FREEDOM_APP_ORIGIN`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`.

It validates the exact HTTPS PWA origin and Access team hostname, then deploys with Access authentication configuration. It no longer provisions a shared API bearer token. The workflow does not create the Cloudflare Access application or its allow policy; those must be configured and verified separately. Do not run the workflow until the account, app hostname, Access application, audience tag, and intended-user policy are ready and deployment is explicitly authorized.

## API

- `GET /health` — public health metadata; `multiUserReady` remains false until the entire product, including Memoh, is isolated and validated.
- `GET /heartbeat` — authenticated scheduled heartbeat.
- `GET /tasks` — authenticated task list for the current Access identity or prototype namespace.
- `POST /tasks` — create an approval-required task with JSON `{"title":"...","details":"..."}`; optional `Idempotency-Key` is scoped to the current user namespace.
- `POST /tasks/:id/approve` — approve the task record for local-device execution.
- `POST /tasks/:id/claim` — claim an approved task and receive a short-lived lease token.
- `POST /tasks/:id/renew` — renew a currently valid lease.
- `POST /tasks/:id/complete` — store text output with the current lease token.
- `POST /tasks/:id/fail` — release a failed run for retry.
- `POST /tasks/:id/cancel` — cancel an open task.
- `DELETE /account/data` — Access-only deletion of the current user's task Durable Object storage; disabled in shared-token prototype mode.

## Remaining production blockers

- Secure server-side Memoh authentication and WebSocket bridge; the current browser token/query-token flow is development-only.
- Per-user Memoh bots, sessions, connector ownership, memory, quotas, deletion, and audit retention.
- Durable server-side planner/executor that consumes action approvals atomically before side effects.
- Real integrations and sandboxed browser execution with restricted egress.
- Physical iPhone PWA/WebGPU tests and live Memoh/Cloudflare Access end-to-end tests.
- Operational monitoring, backup/recovery, key rotation, incident response, dependency/license review, and a private staging rollout.

No live account credentials are stored in this repository, and no deployment has been performed by these changes.
