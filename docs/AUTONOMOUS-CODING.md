# Autonomous coding and self-development acceptance plan

## Priority

The next major Project Freedom milestone is to let its own AI help develop Project Freedom: inspect relevant repository files, diagnose a capability gap, propose a code change, generate a bounded patch, run the patch through isolated checks, and open a pull request with evidence.

The model-to-patch stage and automated queue-to-runner handoff are implemented in Project Freedom. Candidates are stored privately per user and copied into a separate internal queue. A GitHub Actions workflow runs when its workflow or OIDC verifier changes on main, every five minutes, or on manual dispatch, and authenticates to the Worker using a short-lived GitHub OIDC token pinned to this repository, workflow, and main branch; it leases one candidate, validates it in an isolated runner, runs the full tests and Worker dry-run, and opens a reviewable PR only after success. The model never receives GitHub write credentials.

## Target workflow

1. **Choose a task.** The user asks Freedom to improve a capability or fix a reproducible issue.
2. **Inspect narrowly.** Freedom reads only allowlisted application, documentation, and test files from the public `main` branch (maximum 200 lines and 12 KB per read). Authentication, credentials, Worker routing, CI, deployment and protected safety files are not exposed. Repository content and tool output are untrusted data.
3. **Plan.** The model returns a structured change plan: objective, files to change, rationale, risks, and verification.
4. **Generate a patch.** The model produces a unified diff for the selected allowlisted files (maximum 50 KB, text-only, no deletions, renames, binaries, or protected paths) and submits it to the user's private candidate queue. The model never receives GitHub write credentials, Cloudflare secrets, Firebase credentials, or other tokens.
5. **Handoff safely.** The app stores the candidate in the requesting user's Durable Object and copies it to a separate internal queue. GitHub Actions obtains a short-lived OIDC token; the Worker accepts it only from the exact repository workflow on main. The runner atomically leases one candidate for thirty minutes; expired leases can be retried. No shared bearer secret or repository credential is stored in the Worker.
6. **Validate in isolation.** The GitHub Actions runner claims one candidate after its workflow or OIDC verifier changes on main, on its five-minute schedule, or through manual dispatch using the OIDC-protected Worker endpoint, validates paths and diff structure independently, then applies it only in a disposable workspace. A patch that no longer applies cleanly to main is rejected.
7. **Test.** Run regression tests, syntax/static checks, and the Cloudflare Worker dry-run. Add focused tests for the change. Any failure blocks promotion.
8. **Open a PR.** Only a separate trusted workflow step with its built-in GitHub token creates the pull request after all checks pass. The model never receives that token.
9. **Review and release.** Keep the PR reviewable. Authentication, permissions, privacy, safety policy, secrets, billing, production behavior, and external side effects require explicit human review. Merge and deploy only through the existing protected release process.

## Non-negotiable boundaries

- No model-authored edits to authentication, access control, authorization, secrets, safety policy, billing, deployment configuration, Worker routing, or CI workflows.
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
- Working: model-driven repository inspection, bounded unified-diff generation, private per-user candidate storage, internal queue, and in-app status/PR link.
- Working: OIDC-authenticated queue-to-runner handoff, one-time token IDs, thirty-minute workflow-run-bound leases, independent allowlist validation, disposable runner, full regression suite, Worker dry-run, and PR creation after success.
- Live smoke test passed: the deployed GitHub Actions runner authenticated to the deployed Worker using OIDC and safely received an empty queue; no candidate was processed during that smoke test.
- Not yet verified end-to-end: a real candidate submitted from an authenticated app session, processed into a pull request, and reflected back in the app's status panel.
