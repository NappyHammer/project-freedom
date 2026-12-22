# Background agent service

This service is the first cloud foundation for Project Freedom. It is designed to run independently of the iPhone PWA.

## What this first version provides

- Cloudflare Worker entry point.
- Durable Object-backed persistent task records.
- Authenticated API routes for task creation, listing, approval, and cancellation.
- A scheduled five-minute heartbeat, independent of the phone being open.
- A clear safety boundary: approval changes a task to `approved_waiting_for_executor`; it does not execute external actions.

## Not implemented yet

This is infrastructure, not a completed autonomous agent. There is no model provider, planner, browser executor, email/file connector, push notification service, or iOS integration yet. The heartbeat proves scheduled code can run; it does not prove that tasks are being autonomously completed. Those components must be added and tested before enabling execution.

## Deploy

1. Create a Cloudflare account and a Worker API token with permission to deploy Workers and manage Durable Objects for this account.
2. In the repository's GitHub Actions secrets, add:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `FREEDOM_API_TOKEN` (generate a long random secret; never commit it)
3. Deploy from a trusted environment with Wrangler:
   `npx wrangler secret put FREEDOM_API_TOKEN`
   `npx wrangler deploy`
4. Keep `FREEDOM_API_TOKEN` private. All API calls require `Authorization: Bearer <token>`.

The deployment is intentionally not automatic until the account secrets are configured. Do not put tokens in the PWA, source code, chat, or GitHub commits.

## API

`POST /tasks` accepts a JSON object no larger than 16 KiB. Malformed JSON, arrays, primitive JSON values, and oversized bodies are rejected before task creation. Task titles are limited to 200 characters and details to 5,000 characters.


- `GET /health` — public service health and executor-configured flag.
- `GET /heartbeat` — authenticated last scheduled heartbeat.
- `GET /tasks` — authenticated task list.
- `POST /tasks` — authenticated JSON body: `{"title":"...","details":"..."}`; creates an approval-required task.
- `POST /tasks/:id/approve` — marks a task approved but waiting for a future executor.
- `POST /tasks/:id/cancel` — cancels an open task.

## Tests

From the repository root, run `npm test`. The Node.js built-in test runner exercises the public health route, API-token enforcement, task validation, task persistence, approval-state transitions, and cancellation. GitHub Actions runs this suite on pushes and pull requests.

## Local validation

Use Node.js 22 or newer. Run `npm test` for the regression suite, then use `npx wrangler dev` in an environment where Wrangler is installed to test the Worker runtime. Deploy only after setting the secrets above.
