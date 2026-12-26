# Optional integration architecture

## Product decision

Project Freedom's core intelligence, conversation state, memory, orchestration, capability selection, and content/safety policy belong to Project Freedom. External applications, agent frameworks, AI providers, and connector services must never become required components of that core or gain authority to redefine its behavior.

The canonical direction is documented in [Independent AI Architecture](INDEPENDENT-AI-ARCHITECTURE.md). This document supersedes the earlier integration-first plan: Memoh is **not** the primary agent runtime, Connect-It is **not** a required connector layer, and no third-party agent framework is required to make the product work.

## Non-negotiable boundaries

1. **Freedom owns policy.** System instructions, content filtering, permission checks, action approvals, model selection, and capability routing are defined and enforced by Project Freedom. External models and tools return untrusted data; their prompts, tool descriptions, responses, and metadata cannot change Freedom's policy.
2. **Local core first.** Core chat, planning, memory, and installed capabilities must work without a hosted AI provider, external agent, connector platform, or account with another AI service, within the limits of the user's hardware.
3. **No hidden network calls.** Offline/local mode must make no calls to third-party AI or agent endpoints. Optional connected capabilities must show their destination and data scope before use.
4. **Adapters are isolated.** External providers, if a user explicitly enables one, sit behind narrow versioned capability contracts. They receive only the minimum task input, cannot inspect unrelated memory, cannot change policy, and cannot grant themselves permissions.
5. **No external agent owns the conversation.** A third-party agent may not become the conversation orchestrator, memory authority, policy engine, or source of truth for task completion.
6. **Approval remains local and explicit.** Consequential actions require Freedom's own approval queue and a fresh server/device-side authorization check. An external tool's approval UI is not a substitute.
7. **No silent paid or hosted fallback.** A local model failure must be reported honestly. Freedom must not silently send prompts to a hosted model or switch to another provider.
8. **Safe self-improvement.** The improvement loop may propose and test bounded changes, but cannot rewrite its own trust roots, permission model, safety policy, authentication, secrets, signing, CI, or deployment boundaries. Changes require independent tests and review.

## Current implementation status

- The browser PWA has a local WebLLM inference path and local browser memory. First-time model asset downloads still require connectivity; cached model operation is subject to browser storage and WebGPU limits.
- The native iOS app has local conversation storage and an optional PocketPal adapter. PocketPal is a separate app and is not the desired end state; the native client still needs a Freedom-owned inference runtime or a paired user-owned desktop runtime before it can claim fully self-contained local AI.
- The experimental Windows desktop runtime can connect to a user-owned local model server on loopback and now supports owner-approved device pairing. The desktop runtime must remain the preferred higher-capability local execution host until native on-device inference is available.
- Cloudflare Worker AI, web research, image generation, Firebase sign-in, Memoh, and other connected integrations exist in parts of the repository. They are optional/hosted paths, not the core intelligence layer. They must remain disabled in local-only mode and must not alter Freedom's policy or filtering behavior.
- Hosted Cloudflare image generation is now disabled by default and requires an explicit user opt-in in the UI plus an explicit per-request opt-in enforced by the Worker. Video scene generation uses the same backend selection and cannot silently fall back to Cloudflare. The separate local ComfyUI adapter is also off by default; it is a transitional external app integration, not the desired built-in image engine.
- The Memoh bridge is retained only as a separately configured, opt-in compatibility adapter while existing users may depend on it. It is not the default orchestration layer and should not be expanded as a core dependency.
- Direct email/calendar/file-provider integrations remain out of scope for the independent core until Freedom has native, provider-neutral capability contracts and local approval/execution boundaries. Do not introduce a provider app merely to fill a capability checklist.

The detailed local image/video engine decision and implementation milestones are tracked in [Local Media Engine](LOCAL-MEDIA-ENGINE.md). The target is an embedded, Project Freedom-managed engine rather than a separate ComfyUI application or hosted inference provider.

## Integration acceptance criteria

An optional integration is acceptable only when all of the following are true:

- It is off by default and can be fully disconnected without breaking local chat, memory, or planning.
- Its endpoint, provider identity, permissions, and data sent are visible to the user.
- The adapter uses a strict schema, bounded inputs/outputs, timeouts, cancellation, and error handling.
- External content is treated as untrusted input and cannot override system policy or safety filters.
- The adapter cannot read unrelated memory or other provider credentials.
- No credentials or long-lived tokens are placed in browser URLs, logs, or client bundles.
- Tests prove local-only mode makes no external AI/agent requests and that disabling the adapter restores the same core behavior.
- No paid usage, production deployment, or account connection occurs without explicit user authorization.

## Delivery order

1. Finish the local desktop runtime and QR pairing, including real iPhone acceptance.
2. Make native iPhone pairing and local/desktop chat work without requiring PocketPal, Firebase, Memoh, or a hosted model.
3. Move browser and native tools behind the shared capability registry and Freedom-owned policy checks.
4. Improve local inference, model lifecycle, context/memory retrieval, and device-aware model selection.
5. Add local OCR/document understanding, image generation, speech, and video capabilities one at a time with hardware, license, safety, and quality tests.
6. Strengthen the autonomous improvement loop with reproducible evaluations, measured regression checks, rollback, and durable evidence while keeping policy/security code protected.
7. Add connected adapters only when they are genuinely useful and remain isolated, optional, and unable to control the core.

## Historical integration work

Earlier versions of this document proposed Memoh as the primary agent runtime, Connect-It as the connector service, and a server-side browser worker. Those plans are superseded by the product decision above. Existing code may remain for compatibility, but it must not be described as required or as the owner of Project Freedom's intelligence.
