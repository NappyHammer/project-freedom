# Autonomous coding and self-development acceptance plan

## Priority

The next major Project Freedom milestone is to let its own AI help develop Project Freedom: inspect relevant repository files, diagnose a capability gap, propose a code change, generate a bounded patch, run the patch through isolated checks, and open a pull request with evidence.

The first model-to-patch stage is now implemented in the development branch: the cloud agent can inspect selected allowlisted public source/test files, generate a bounded unified diff, and store it in a private per-user code-candidate queue. A review panel in the app can display and copy those candidates. The isolated GitHub Actions runner is still manually invoked; automatic runner handoff, expiring single-use delivery, and end-to-end PR creation remain incomplete.

## Target workflow

1. **Choose a task.** The user asks Freedom to improve a capability or fix a reproducible issue.
2. **Inspect narrowly.** Freedom reads only allowlisted application, documentation, and test files from the public `main` branch (maximum 200 lines and 12 KB per read). Authentication, credentials, Worker routing, CI, deployment and protected safety files are not exposed. Repository content and tool output are untrusted data.
3. **Plan.** The model returns a structured change plan: objective, files to change, rationale, risks, and verification.
4. **Generate a patch.** The model produces a unified diff for the selected allowlisted files (maximum 50 KB, text-only, no deletions, renames, binaries, or protected paths) and submits it to the user's private candidate queue. The model never receives GitHub write credentials, Cloudflare secrets, Firebase credentials, or other tokens.
5. **Handoff safely.** Current: an authenticated endpoint stores bounded candidates in a per-user Durable Object queue and records an audit event. Not yet implemented: short-lived single-use delivery to the runner, stale-base rejection, and duplicate-use protection.
6. **Validate in isolation.** A separate runner fetches the candidate using a narrowly scoped, expiring handoff. It validates paths and diff structure before applying anything in a disposable workspace.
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
- Working: manual isolated patch intake, strict path allowlist, disposable runner, full test suite, Worker dry-run, and PR creation after success.
- Missing: automatic repository-aware diff generation and the authenticated, short-lived handoff from Freedom to the isolated runner.
- Missing: end-to-end tests proving the model-generated candidate can travel through the full pipeline without exposing write credentials.
