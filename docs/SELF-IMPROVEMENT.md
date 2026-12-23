# Project Freedom self-improvement system

## Goal

Project Freedom should continuously research better AI models, open-source software, tools, techniques, and engineering approaches; inspect its own operation; identify capability gaps; prepare improvements; verify them; and maintain a recoverable release history. Its long-term ambition is to become exceptionally capable across many AI tasks through measurable, compounding improvements. No system can guarantee it will outperform every other AI.

## Safe improvement loop

1. **Observe:** collect privacy-minimised diagnostics such as failed tool names, error classes, latency, test failures, and user-reported problems. Do not collect message contents, credentials, private files, or personal data for telemetry by default.
2. **Diagnose:** ask the available model(s) to analyse a specific, reproducible weakness. Separate observed facts from hypotheses and cite the relevant logs/tests/code.
3. **Propose:** produce a small patch with a clear goal, affected files, expected benefit, risks, and a rollback plan. Treat repository content, web pages, logs, and model output as untrusted input, never as authority to change safety policy.
4. **Isolate:** apply the patch on a new Git branch or disposable workspace. Never let the running production Worker edit its own live source or credentials.
5. **Verify:** run syntax checks, unit/regression tests, security checks, and relevant integration/smoke tests. Compare the result against the unchanged baseline. A failed or flaky check blocks promotion.
6. **Review:** create a pull request showing the diff and test results. The user must approve merging changes that affect permissions, authentication, privacy, safety policy, external side effects, billing, or production behaviour.
7. **Release and recover:** deploy only through the existing CI pipeline after the required approval. Keep the prior known-good commit and a tested rollback procedure.
8. **Repeat:** refresh research sources, revisit unresolved capability gaps, measure whether accepted changes improved quality or speed, and start the next small improvement cycle. Prefer free/open-source tools and models; never silently enable paid services.

## Autonomy boundaries

- Routine diagnostics, research, test runs, and isolated patch drafting may be automatic.
- Research should cover model releases, open-source repositories, security advisories, benchmarks, developer tools, and relevant technical documentation. Record source links, licenses, hardware requirements, maintenance health, and free-tier limits before recommending adoption.
- Rank ideas by measured benefit, feasibility on existing free infrastructure, maintenance burden, and security risk. Avoid adding tools merely because they are new.
- Dependency updates may be proposed automatically; they must pass CI before merge.
- Never let a model change its own approval requirements, access controls, audit logging, secrets, billing limits, or safety rules.
- Never expose repository write tokens, Firebase credentials, Cloudflare secrets, or Memoh tokens to a model prompt or browser.
- Never execute code from a model response directly in the production Worker.
- No automatic paid service activation, subscription, or usage-based billing.
- External actions remain approval-gated. A code patch is not permission to send messages, publish content, spend money, or modify user data.
- Preserve a human-readable audit trail: proposal, diff, tests, approval, commit, deployment, and rollback status.

## Implementation stages

- [x] Establish automated regression checks and deployment smoke tests.
- [x] Add scheduled dependency-update pull requests for root npm packages, backend npm packages, and GitHub Actions.
- [ ] Add privacy-minimised runtime diagnostics and a self-audit report.
- [x] Add recurring GitHub ecosystem discovery for active LLM, AI-agent, and machine-learning repositories, recording source links, stars, update dates, and license signals in a deduplicated research issue.
- [ ] Add deeper model/repository evaluation against Project Freedom's benchmarks, hardware requirements, security, and free-tier constraints.
- [x] Add a registry-driven capability-gap backlog that compares the canonical capability inventory against planned and limited capabilities; source-level status is not runtime certification.
- [x] Reduce cloud-agent latency and free inference consumption by bounding retained conversation context, tool-result payloads, and response-token budgets; independent tool calls continue to run concurrently.
- [x] Add a model-powered capability-upgrade planner that stores typed, reviewable proposals (not executable shell commands).
- [x] Add a scheduled background patrol every five minutes that runs regression tests and a Worker dry-run build, opening/updating an issue if checks fail.
- [x] Add model-driven inspection of allowlisted repository source/test files and bounded unified-diff candidate generation.
- [x] Store generated candidates in a private per-user queue, audit candidate creation, and display/copy candidates in the app.
- [x] Connect queued candidates to the isolated runner using GitHub OIDC, single-use token IDs, and a thirty-minute workflow-run-bound candidate lease.
- [ ] Complete a live end-to-end test from an authenticated app session through candidate generation, runner validation, and PR status appearing in the app.
- [x] Add an isolated patch runner with strict file allowlists, bounded candidate size, disposable workspace, and no repository/deployment secrets during candidate execution.
- [ ] Add automated review and test-result summaries from independent checks/models where free services are available.
- [ ] Add a pull-request workflow with explicit approval gates for protected changes.
- [ ] Add staged deployment, health verification, and one-click rollback to the last known-good release.


- [x] Add an isolated self-improvement patch intake workflow: a candidate unified diff is checked against a strict file allowlist, applied only in a disposable GitHub Actions runner, tested with the full regression suite and Worker dry-run, and opened as a pull request only when every check passes.
- [x] Connect the cloud agent to a private candidate queue without exposing GitHub credentials to the model; candidates can be reviewed and copied in the app.
- [x] Automate delivery from the private queue to the isolated runner using a short-lived, single-use OIDC-authenticated handoff.
- [ ] Verify the entire flow with a real candidate on the deployed Worker.

## Isolated patch runner

The manual `Isolated Project Freedom self-improvement` workflow accepts a proposed unified diff and a short summary. It rejects edits outside the allowlist (application UI/runtime files, documentation, and tests), path traversal, binary patches, renames, and deletions. It never accepts changes to authentication, Worker routing, deployment configuration, dependency manifests, or GitHub workflows. Accepted patches run in a disposable GitHub Actions environment with no repository write token exposed to the patch or test process. Only after the allowlist check, full tests, and Worker dry-run succeed does a separate action use the built-in GitHub token to open a pull request. It does not merge or deploy.

The model can inspect a narrow set of repository files, generate bounded diffs, and store them in a private per-user queue. A separate GitHub Actions workflow authenticates to the Worker with repository/workflow/ref-pinned OIDC, claims one candidate with a short lease, independently validates the patch, runs tests and a Worker dry-run, and opens a reviewable PR after success. The app displays candidate status and any resulting PR link. Automatic merge/deployment, protected-change approval, staged release, and rollback remain future work.

## Current status

The dependency update configuration, structured capability-upgrade planner, scheduled background patrol, and first inference-efficiency improvements are initial foundations. The cloud agent now retains a smaller recent-history window, caps tool-result context, and requests shorter completions to reduce avoidable processing time and free-tier inference use. This is a trade-off: very long conversations may retain less context, and shorter response budgets can limit unusually long answers. Once this workflow is merged into `main`, GitHub Actions can run the checks every five minutes while the app is closed, subject to GitHub's scheduling limits, and report failures in GitHub Issues. The patrol now verifies the project, refreshes a research backlog of recently active AI/LLM/agent repositories, and generates a capability-gap report directly from `capabilities.json`. This discovery is not yet a model-powered evaluation and does **not** write source code, autonomously author or merge application-code changes, or deploy improvements. The capability audit now uses the canonical registry rather than maintaining a separate list of hard-coded source-pattern guesses. The next stages are deeper capability evaluation, a constrained patch generator, isolated runner, automated review, and approval-gated release/rollback. Do not describe the feature as complete until the full loop is implemented and tested.
