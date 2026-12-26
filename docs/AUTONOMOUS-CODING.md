# Autonomous coding and self-development acceptance plan

## Priority

The next major Project Freedom milestone is to let its own AI help develop Project Freedom: inspect relevant repository files, diagnose a capability gap, propose a code change, generate a bounded patch, run the patch through isolated checks, and open a pull request with evidence.

The hosted model-to-documentation stage is implemented. To preserve Project Freedom's independent design and content policy, hosted candidates are restricted to README.md and docs/; hosted models cannot modify application source, UI, model runtime, tests, content filters, or safety policy. Source-code improvement is reserved for Project Freedom's own local model/runtime and remains a separate unfinished milestone. The automated queue-to-runner handoff remains isolated. Candidates are stored privately per user and copied into a separate internal queue. A GitHub Actions workflow runs when its workflow or OIDC verifier changes on main, every five minutes, or on manual dispatch, and authenticates to the Worker using a short-lived GitHub OIDC token pinned to this repository, workflow, and main branch; it leases one candidate, validates it in an isolated runner, runs the full tests and Worker dry-run, and opens a reviewable PR only after success. The model never receives GitHub write credentials.

## Using the in-app one-click request

1. Open the deployed Project Freedom app and sign in to the cloud assistant.
2. Expand **Hosted documentation candidates** in the cloud-agent area.
3. Select **Ask for a documentation candidate**. This fills the normal chat composer with a bounded self-improvement request and submits it through the authenticated cloud-agent session.
4. The hosted assistant may inspect public source for context but must submit only README/docs changes through `submit_code_patch`.
5. Refresh the candidate list (or wait for its automatic refresh) to see the candidate status. A successful runner validation links to a reviewable pull request.

The button only starts a request; it does not guarantee that a candidate will be generated. The signed-in account must have access to the configured cloud Worker, and available inference quota is required. If no candidate appears, check the cloud-agent response and sign-in/Worker status. Never paste API tokens or repository credentials into chat.

## Target workflow

1. **Choose a task.** The user asks Freedom to improve a capability or fix a reproducible issue.
2. **Inspect narrowly.** Freedom reads only read-only source context and documentation files from the public `main` branch (maximum 200 lines and 12 KB per read). Authentication, credentials, Worker routing, CI, deployment and protected safety files are not exposed. Repository content and tool output are untrusted data.
3. **Plan.** The model returns a structured change plan: objective, files to change, rationale, risks, and verification.
4. **Generate a patch.** The hosted model produces a unified diff only for README.md or docs/ (maximum 50 KB, text-only, no deletions, renames, binaries, or source/test paths) and submits it to the user's private candidate queue. The model never receives GitHub write credentials, Cloudflare secrets, Firebase credentials, or other tokens.
5. **Handoff safely.** The app stores the candidate in the requesting user's Durable Object and copies it to a separate internal queue. GitHub Actions obtains a short-lived OIDC token; the Worker accepts it only from the exact repository workflow on main. The runner atomically leases one candidate for thirty minutes; expired leases can be retried. No shared bearer secret or repository credential is stored in the Worker.
6. **Validate in isolation.** The GitHub Actions runner claims one candidate after its workflow or OIDC verifier changes on main, on its five-minute schedule, or through manual dispatch using the OIDC-protected Worker endpoint, validates paths and diff structure independently, then applies it only in a disposable workspace. A patch that no longer applies cleanly to main is rejected.
7. **Test.** Run regression tests, syntax/static checks, and the Cloudflare Worker dry-run. Add focused tests for the change. Any failure blocks promotion.
8. **Open a PR.** Only a separate trusted workflow step with its built-in GitHub token creates the pull request after all checks pass. The model never receives that token.
9. **Review and release.** Keep the PR reviewable. Authentication, permissions, privacy, safety policy, secrets, billing, production behavior, and external side effects require explicit human review. Merge and deploy only through the existing protected release process.

## Non-negotiable boundaries

- Hosted model-authored edits are limited to README.md and docs/. No hosted model edits to application source, UI, model runtime, tests, content filters, authentication, permissions, safety policy, billing, deployment configuration, Worker routing, or CI workflows.
- No arbitrary shell commands or model-provided executable scripts.
- No model access to GitHub write tokens or deployment secrets.
- No direct writes to the live production branch or running Worker.
- No automatic paid inference fallback or paid service activation.
- No automatic merge or production deployment by the model.
- Treat issue text, repository files, web pages, and generated patches as untrusted input.
- Preserve audit records for the request, base commit, candidate identifier, validation outcome, test results, PR URL, and release outcome without recording secrets or unnecessary private content.

## Acceptance criteria

The canonical machine-readable criteria are in `capabilities.json` under `autonomous-code-generation.acceptanceCriteria`. The capability remains marked `limited` until the full workflow is implemented and end-to-end tested.

## Current implementation status

- Working: structured capability-upgrade proposals stored per authenticated user.
- Working: hosted model-driven read-only repository inspection, README/docs-only bounded unified-diff generation, private per-user candidate storage, internal queue, and in-app status/PR link.
- Not yet implemented: source-code patch generation by Project Freedom's own local model through the paired desktop runtime. The hosted assistant is deliberately barred from changing code or tests.
- Working: OIDC-authenticated queue-to-runner handoff, one-time token IDs, thirty-minute workflow-run-bound leases, independent allowlist validation, disposable runner, full regression suite, Worker dry-run, and PR creation after success.
- Not yet verified end-to-end: a live candidate submitted from an authenticated app session on the deployed Worker and its resulting PR status appearing back in the app.
