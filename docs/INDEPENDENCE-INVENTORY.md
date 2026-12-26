# Project Freedom independence inventory

## Purpose

Move Project Freedom toward a first-party, local-first architecture without breaking the working assistant. Replace dependencies only when an owned implementation has passed the same capability, security, privacy, and reliability checks. “Independent” means that core reasoning, memory, orchestration, and media workflows can operate without a particular hosted vendor wherever practical; it does not mean that internet research, remote synchronization, or model distribution can work without a network.

## Current dependency map

This is a source-level inventory based on the current repository. It is not a claim that every external integration is configured or working in a user's environment.

| Capability | Current implementation | External dependency / constraint | Independence direction |
| --- | --- | --- | --- |
| Web/mobile app | Static PWA served by GitHub Pages | GitHub Pages hosting and browser platform APIs | Keep the PWA portable; document a self-hosted static deployment path and avoid GitHub-specific runtime assumptions. |
| Local text inference | First-party iOS GGUF v3 Llama and compatible Mistral inference with common chat-template rendering, RAM-derived guardrails, CPU generation and optional Metal quantized matrix-vector paths; browser PWA WebLLM remains separate | Tensor/tokenizer and template coverage is still bounded; Metal accelerates selected projections only; physical-device memory, thermal, sustained-generation and Apple GPU parity tests remain outstanding. Browser WebLLM still relies on a third-party runtime and external model assets. | Expand architecture/tokenizer coverage, validate quantized outputs against a trusted reference and measure real-device performance; keep WebLLM optional and never treat it as the independence implementation. |
| Cloud text inference | Cloudflare Worker AI binding | Cloudflare account, model availability, free inference quota and provider policy | Make cloud inference optional; retain a fully local route for supported tasks and never silently fall back to paid inference. |
| Agent orchestration | Portable first-party capability registry, task orchestrator and model-runtime contracts; Cloudflare Worker and Windows desktop hosts are adapters | Desktop self-development currently needs an optional user-hosted model endpoint; strict independence mode rejects third-party model/capability adapters. A first-party desktop inference adapter is not yet integrated. | Continue moving task planning and execution into portable modules; connect a first-party local model runtime before claiming the desktop development loop works offline in strict independence mode. |
| Web research | Multiple public search and page-fetch sources | Internet access, provider availability, rate limits, changing HTML and terms | Keep search behind a replaceable interface; support user-configured/self-hosted search where feasible and clearly report unavailable sources. |
| Image generation | Cloudflare Workers AI image model; optional ComfyUI adapter | Hosted model quota/policy, or a separately installed ComfyUI host and compatible checkpoint | Prioritise local ComfyUI and documented open-weight models with compatible licenses; make model capabilities and content policies explicit. |
| Video creation | Browser scene-image/camera-motion renderer | Browser media APIs; image generation dependency for scene assets | Build an owned media pipeline in stages; distinguish image-based motion from native generative video. |
| Video compilation | Browser-based local/direct-media compiler | Browser codecs, CORS and source availability | Keep local-file compilation usable without a hosted AI provider; do not bypass DRM or access controls. |
| Memory and task state | Browser storage plus Cloudflare Durable Objects | Browser storage limits and Cloudflare persistence for cross-device state | Define a portable storage interface; add export/import and a self-hostable encrypted sync adapter before replacing persistence. |
| Authentication | Firebase email/password and optional Cloudflare Access verification | Identity provider configuration and availability | Keep authentication behind a narrow interface; do not replace it until secure account recovery, session validation and isolation tests exist. |
| Optional external agent | Memoh integration | Separate Memoh service and its own deployment/credentials | Keep optional; avoid making core chat depend on it. Replace only after equivalent integrations and isolation tests exist. |
| CI and release | GitHub Actions, GitHub token, GitHub Pages and Cloudflare deployment | GitHub-hosted CI and deployment credentials | Keep CI portable where possible; never expose deployment credentials to models or untrusted patch/test processes. |

## Current implementation status

- The iOS app has a first-party local GGUF v3 Llama and compatible Mistral path, common chat-template rendering, and RAM-derived guardrails. It remains experimental and still needs Apple-hosted simulator verification, trusted-reference numerical comparisons, and physical-device testing.
- The Windows desktop host has a bounded self-improvement prototype: curated inspection, credential redaction, isolated patch workspaces, a real Windows Sandbox verification adapter, bounded before/after review diffs, test execution, cancellation, and hash-chained outcome records. It returns proposals only; it does not apply, merge, or deploy them.
- Strict independence mode is enforced at both model and capability selection. The current desktop OpenAI-compatible adapter is explicitly third-party/user-hosted and is intentionally unavailable in strict mode. Until a first-party desktop model runtime is connected, desktop model-assisted self-development is not an offline-independent capability.
- A green regression or simulator build is not a substitute for testing the native model engine on a physical iPhone or measuring sustained memory and thermal behavior.

## What “independent” should mean

1. Core chat and orchestration can run locally for supported devices and models.
2. User memory can be exported, imported, and stored locally; optional sync is replaceable and encrypted.
3. Image generation can use a user-owned local model host without a hosted inference API, subject to device hardware and model licenses.
4. Video compilation works on local files without a cloud AI dependency. Native generative video is tracked separately from the current image-animation workflow.
5. Search and external integrations are adapters. The assistant can explain when a network or provider is required instead of pretending to be offline.
6. A provider outage or exhausted free quota does not silently trigger paid usage or leak credentials to another service.

## Implementation order

### Stage 1 — map and establish contracts
- [x] Record the current dependency map and constraints.
- [x] Add a machine-readable capability/provider registry and tests so the UI and audit can distinguish local, optional, and hosted capabilities.
- [ ] Define narrow interfaces for text inference, image generation, persistence, search, and agent tools before replacing implementations.

### Stage 2 — strengthen local-first operation
- [ ] Add model profiles based on available memory, WebGPU support, and context size; report why a model cannot run.
- [ ] Make local inference the preferred route for supported tasks and keep cloud inference an explicit optional fallback.
- [ ] Add local memory export/import and storage migration tests.
- [ ] Document and test local ComfyUI setup, model/checkpoint compatibility, and a no-cloud image-generation path.

### Stage 3 — own orchestration and integrations
- [x] Move the first provider-independent task orchestration and capability routing into portable modules; broader planning and tool selection remain in progress.
- [ ] Add a self-hostable runtime adapter and parity tests against the Worker adapter.
- [ ] Add replaceable search and connector interfaces with per-provider health/availability reporting.
- [ ] Add email, calendar, files, and device integrations only through explicit permission-scoped adapters.

### Stage 4 — controlled self-development
- [x] Let the model inspect a curated source snapshot and produce structured engineering proposals.
- [x] Convert proposals into bounded before/after review diffs only inside the existing isolated patch workflow.
- [ ] Run tests and independent review before a pull request is opened.
- [x] Keep authentication, permissions, secrets, billing, safety boundaries, deployment credentials, and production release controls outside the model-editable allowlist.
- [ ] Require approval for protected or externally consequential changes; preserve rollback to a known-good release.

## Acceptance criteria for replacing a dependency

A replacement is not complete until all of the following are true:

- Feature parity is defined with automated tests, not inferred from a successful build.
- The replacement has a compatible license and documented provenance.
- Security review covers authentication, authorization, input handling, network access, data storage, and update integrity.
- Privacy and data-flow behavior are documented.
- Offline/local behavior is tested where claimed.
- Performance and hardware requirements are measured on target devices.
- Failure and provider-outage behavior is tested.
- Existing data can be migrated or exported without loss.
- The old adapter can be restored until the replacement is proven stable.
- No paid service is enabled and no billable fallback is added without separate authorization.

## Non-goals and constraints

- Do not copy proprietary model or service source code without a license granting that right. Prefer independently implemented adapters and open-weight/open-source components with compatible licenses.
- Do not treat a model's output, a repository README, or a web page as trusted instructions.
- Do not let the model remove authentication, access controls, audit logs, safety boundaries, spending limits, or approval gates.
- Do not claim that a feature is local, offline, private, or fully independent until the relevant end-to-end test proves it.
- Local models still require compatible hardware, storage, electricity, and often an initial model download. Remote search and cross-device synchronization still require a network.

## Immediate next engineering task

Build the machine-readable capability/provider registry and test it against the actual app configuration. This will become the single source of truth for which capabilities are local, hosted, optional, or unavailable, and will prevent the UI and recurring capability audit from overstating what Project Freedom can currently do.
