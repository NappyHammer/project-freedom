# Background agent service

This service is the first cloud foundation for Project Freedom. It is designed to run independently of the iPhone PWA.

## What this first version provides

- Cloudflare Worker entry point and an explicit Wrangler deployment configuration.
- Durable Object-backed persistent task records.
- Authenticated API routes for task creation, listing, approval, and cancellation. Task creation requires JSON, enforces a 16 KB streamed request-body limit, and validates object shape, title length (1–200 characters), and details type/length (up to 5,000 characters) without silently truncating input. Optional `Idempotency-Key` values make client retries safe for 24 hours (bounded to 500 retained keys).
- A scheduled five-minute heartbeat, independent of the phone being open.
- A clear safety boundary: approval changes a task to `approved_waiting_for_executor`; it does not execute external actions.
- An Approvals-view prototype client in the PWA for connecting to this API, creating/listing tasks, and approving/cancelling queue records. Its bearer token is memory-only in the page; the UI warns about the single-user prototype boundary and lack of an executor.

## Security scope — prototype only

This API is a **single-user prototype**, not a multi-user service. It currently uses one shared bearer token and one global Durable Object namespace; every client holding that token can read and transition the same task records. Do not distribute the token or expose this service to multiple users. Per-user authentication, authorization, task partitioning, audit identity, and rate limiting are required before any multi-user or public deployment. The task approval endpoints record state only; no executor is attached.

Do not place the API token in the PWA, source code, chat, or GitHub commits. Do not deploy this prototype as a public multi-user service.

## Configure and deploy

The repository now includes `backend/wrangler.toml`, including the Worker entry point, Durable Object binding/migration, and five-minute cron trigger. No account identifiers, secrets, or app origin are hard-coded.

1. Install Node.js 22 or newer and run `npm install` if you want a local lockfile-managed toolchain.
2. Authenticate Wrangler from a trusted machine: `npx wrangler login`.
3. In the Cloudflare dashboard, create the Worker variable `FREEDOM_APP_ORIGIN` and set it to the exact deployed PWA origin. Do not use `*`. Until the actual Pages origin is known and configured, browser cross-origin requests will not be allowed.
4. Set the API secret interactively: `npx wrangler secret put FREEDOM_API_TOKEN --config backend/wrangler.toml`. Never paste it into a source file or command-line argument.
5. Run a local development instance with `npm run worker:dev`.
6. For GitHub Actions deployment, configure repository secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `FREEDOM_API_TOKEN`, plus repository variable `FREEDOM_APP_ORIGIN` (the exact HTTPS origin, with no path or trailing slash). Review the values, then manually run **Deploy background agent** from Actions. This workflow deploys the Worker and sets its API secret; it does not publish the PWA.
7. Do not deploy the current single-user prototype for public or multi-user use.

Deployment is deliberately not automatic. No Cloudflare account access or secrets are present in this repository, and no deployment has been performed by these changes.

## API

- `GET /health` — public service health and executor-configured flag.
- `GET /heartbeat` — authenticated last scheduled heartbeat.
- `GET /tasks` — authenticated task list.
- `POST /tasks` — authenticated JSON body: `{"title":"...","details":"..."}`; creates an approval-required task. Optionally send an `Idempotency-Key` header (1–128 visible ASCII characters) so network retries return the original task instead of creating duplicates. Reusing a key with a different payload returns HTTP 409.
- `POST /tasks/:id/approve` — marks a task approved but waiting for a future executor.
- `POST /tasks/:id/cancel` — cancels an open task.

## Tests

From the repository root, run `npm test`. The Node.js built-in test runner exercises the public health route, API-token enforcement, exact-origin CORS, task validation, idempotent retries, task persistence, approval-state transitions (including concurrent approval races), and cancellation. GitHub Actions runs this suite on pushes and pull requests.

## Important gaps

There is no model provider, planner, browser executor, email/file connector, push notification service, or native iOS integration yet. The heartbeat proves scheduled code can run; it does not prove that tasks are being autonomously completed. These components require a separate secure design and real integration tests before enabling execution.
