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
- [x] Connect queued candidates to the isolated runner using GitHub OIDC, single-use token IDs, and a thirty-minute workflow-run-bound candidate lease; verify the live OIDC claim endpoint.
- [ ] Complete a live end-to-end test using a real candidate created from an authenticated app session, through runner validation, PR creation, and status appearing in the app. The OIDC claim path itself has passed a live smoke check with an empty queue.
- [x] Add an isolated patch runner with strict file allowlists, bounded candidate size, disposable workspace, and no repository/deployment secrets during candidate execution.
- [ ] Add automated review and test-result summaries from independent checks/models where free services are available.
- [ ] Add a pull-request workflow with explicit approval gates for protected changes.
- [ ] Add staged deployment, health verification, and one-click rollback to the last known-good release.


- [x] Add an isolated self-improvement patch intake workflow: a candidate unified diff is checked against a strict file allowlist, applied only in a disposable GitHub Actions runner, tested with the full regression suite and Worker dry-run, and opened as a pull request only when every check passes.
- [x] Connect the cloud agent to a private candidate queue without exposing GitHub credentials to the model; candidates can be reviewed and copied in the app.
- [x] Automate delivery from the private queue to the isolated runner using a short-lived, single-use OIDC-authenticated handoff.
- [ ] Verify the entire flow with a real candidate on the deployed Worker.

## Isolated patch runner

The manual `Isolated Project Freedom self-improvement` workflow remains available for manual patch intake. In addition, the cloud model can inspect allowlisted repository files, generate a bounded unified diff, and submit it to the authenticated user's private candidate queue. The Worker copies queued candidates to a separate internal queue. A scheduled GitHub Actions workflow authenticates to that queue with a short-lived GitHub OIDC token pinned to this repository, the exact workflow, and the main branch. It atomically leases one candidate, validates the patch independently, applies it only in a disposable workspace, runs the full regression suite and Cloudflare Worker dry-run, and opens a pull request only after success. A separate trusted step uses the built-in GitHub token to create the PR; the model and candidate-execution job never receive repository write credentials. The app displays validation status and the PR link.

The live OIDC smoke check has succeeded against the deployed Worker, confirming the runner identity and queue endpoint. No real model-generated candidate has yet completed the full journey from an authenticated app session to a created PR and updated in-app status. Therefore the automatic runner infrastructure is implemented, but end-to-end model-to-PR behavior remains awaiting that real-candidate test. Automatic merge/deployment, protected-change approval, staged release, and rollback remain future work.

## Current status

The dependency update configuration, structured capability-upgrade planner, scheduled background patrol, and first inference-efficiency improvements are initial foundations. The cloud agent now retains a smaller recent-history window, caps tool-result context, and requests shorter completions to reduce avoidable processing time and free-tier inference use. This is a trade-off: very long conversations may retain less context, and shorter response budgets can limit unusually long answers. Once this workflow is merged into `main`, GitHub Actions can run the checks every five minutes while the app is closed, subject to GitHub's scheduling limits, and report failures in GitHub Issues. The patrol now verifies the project, refreshes a research backlog of recently active AI/LLM/agent repositories, and generates a capability-gap report directly from `capabilities.json`. This discovery is not yet a model-powered evaluation and does **not** write source code, autonomously author or merge application-code changes, or deploy improvements. The capability audit now uses the canonical registry rather than maintaining a separate list of hard-coded source-pattern guesses. The next stages are deeper capability evaluation, a constrained patch generator, isolated runner, automated review, and approval-gated release/rollback. Do not describe the feature as complete until the full loop is implemented and tested.


## Protected self-improvement controls

The patch workspace and deterministic proposal policy refuse autonomous edits to authentication, Firebase configuration, Worker routing and deployment, capability enforcement, iOS entitlements and approval controls, service-worker/model-worker integrity, permission and independence-mode checks, the development-cycle policy, learning-store integrity, project inspection, patch-workspace isolation, sandbox execution, desktop startup/certificate wiring, installer/launcher controls, and their regression tests. These controls require a separate, human-led maintenance path; the autonomous improvement loop cannot weaken its own safety boundary.


## Local autonomous development bootstrap

The desktop can assemble a review-only model-backed development cycle when all of these are explicitly configured:

- `FREEDOM_PROJECT_DIRECTORY` points to the project folder Freedom is allowed to inspect.
- `FREEDOM_MODEL` names a model served by the loopback OpenAI-compatible endpoint (default `http://127.0.0.1:11434/v1`).
- A supported OS-level sandbox is available: Windows Sandbox, or Docker with an immutable local Node image. Swift tasks additionally require the separately pinned offline Swift sandbox image.

The model endpoint is an optional user-hosted local collaborator, not a hosted AI dependency. No model endpoint means no model-backed cycle. Setting `FREEDOM_INDEPENDENCE_MODE=1` enforces the strict Freedom-owned runtime policy; the current user-hosted adapter will then be unavailable until a Freedom-owned local model runtime is connected.

The development cycle supports JavaScript and Swift source. It selects the fixed Swift package profile for Swift/iOS and GGUF/Metal tasks only when the pinned offline Swift image is available; other tasks use fixed Node test/check profiles. It verifies the baseline before asking the model for a narrow patch, keeps existing tests immutable, permits new regression tests, verifies the candidate in the OS sandbox, and returns a review-only proposal with a patch fingerprint. Native authentication, entitlements, model-vault, memory-budget, engine-loading, and other protected controls remain outside the patch boundary. The current measurement is a non-regression check, not a performance-improvement claim. It never applies the patch automatically.


The current model-driven development stage reports a `verification` measurement: baseline checks passed and candidate checks passed. It does not invent a numeric performance or quality score. Numeric `benchmark` measurements are accepted only when both values are finite normalized scores and the candidate is no worse than baseline. Verification-only learning records store null benchmark scores.


### Measurement semantics

A model-driven cycle currently reports only whether the baseline and candidate verification gates passed. This is a binary non-regression gate, not a fabricated quality or speed score. The policy accepts that explicit verification result or a separately measured normalized benchmark where the candidate is no worse than baseline. Learning records leave benchmark score fields null for verification-only cycles.


The autonomous patch boundary also protects the model-driven development stages, the local desktop runtime and authentication path, pairing and trusted-device stores, and their regression tests. These components define how models are selected, what project data is exposed, how a workstation is authenticated, and how verification is isolated; they cannot be modified by the self-improvement loop.


## Model-assisted agent loop

The desktop exposes `agent.task.run` only when the caller has the `agent.tasks.run` permission and a permitted local model runtime is available. The planner can select only registered capabilities that are both available and granted to that caller. It executes at most eight steps sequentially, passes predecessor outputs only through explicit dependency references, and never runs arbitrary shell commands or network requests. Existing capability permission checks remain in force for every step.

Memory search is lexical and bounded. It is used only when the caller also has `memory.notes.read`; the agent does not silently persist a new memory summary. The task runner returns the structured step results alongside a generated summary, so the actual statuses remain auditable.

For the desktop owner, permissions remain disabled by default. To explicitly grant them in the launch environment, set `FREEDOM_GRANTED_PERMISSIONS` to a comma-separated list such as `agent.tasks.run,memory.notes.read`. A paired device must separately receive the `capabilities.run` scope and the individual capability permissions it is allowed to use. No permission is automatically granted by enabling the agent.


## Reviewable patch contents

A successful cycle now returns bounded before/after contents for every changed file, alongside its SHA-256 fingerprint and line-count metadata. Existing source is redacted before being returned, and a proposed after-image containing credential-like material is rejected rather than hidden behind redaction. The review payload is capped at 128 KiB per file and 512 KiB total. Learning records retain only structured outcome metadata and hashes, never source contents or diffs.
