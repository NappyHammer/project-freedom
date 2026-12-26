# Project Freedom Independence Decision

**Status:** Accepted product and architecture requirement  
**Scope:** All new architecture, dependencies, capability modules, and runtime work  
**Applies to:** Browser, iOS, desktop, and user-owned execution hosts

## Decision

Project Freedom must become an independently controlled AI product. Its core intelligence and task-completion path must not depend on third-party AI applications, agent frameworks, hosted model APIs, or vendor-operated orchestration services.

Project Freedom owns its:
- conversation and reasoning orchestration;
- planning, task graphs, tool selection, and execution lifecycle;
- memory formats, retrieval, provenance, and user controls;
- capability contracts, permissions, approvals, and audit trail;
- model/runtime abstraction and model lifecycle management;
- generation interfaces for text, code, images, audio, and video;
- local data handling, validation, and output verification.

The product must not be a thin shell that delegates its essential intelligence or task completion to another company's application.

## Hard dependency rules

1. **No mandatory third-party AI runtime.** A third-party inference app, SDK, agent framework, model server, or hosted API must not be required for core functionality.
2. **No vendor-controlled task gate.** Core task routing must not depend on a vendor's service, account, policy endpoint, approval, quota, or availability.
3. **No silent delegation.** Project Freedom must never silently route a local task to a hosted provider or another app. Any optional adapter must be explicitly enabled and visible.
4. **Owned orchestration.** Third-party libraries must not own the conversation loop, planning authority, tool permissions, memory, or task execution policy.
5. **Local and user-controlled by default.** Core data and inference should run on the device or hardware controlled by the user. A user-owned computer may provide more compute, but the Project Freedom runtime—not a third-party AI application—should own the execution path.
6. **Replaceable model assets.** Model weights must be locally stored and managed by Project Freedom where licensing permits. Record model provenance, license, supported tasks, resource needs, and known limitations before offering a model.
7. **No automatic downloads or paid services.** Large model downloads, remote connections, and any potentially chargeable service require clear user choice. No paid fallback is permitted.
8. **No weakening security for autonomy.** Independence does not authorize bypassing OS permissions, sandboxing, app review requirements, user approval, or other security controls.
9. **No false capability claims.** A capability is available only after its actual local runtime, model assets, hardware, and permission checks pass. If unavailable offline, say so.
10. **Third-party platform APIs are boundary adapters only.** Apple frameworks and OS APIs may be used for device functions such as photos, files, camera, speech, calendar, and notifications. They must not become the owner of Project Freedom's intelligence or task policy.

## Distinguish software from model assets

A model file and the software that executes it are separate dependencies. Project Freedom may evaluate openly licensed model weights as replaceable assets, but must not confuse locally stored weights with an independently controlled runtime. The long-term goal is to own the inference lifecycle and interfaces, including loading, tokenization/processing, execution, cancellation, resource management, and output validation.

A locally running third-party framework is still a third-party software dependency. Calling it "local" does not make it Project Freedom-owned. Such frameworks may be used for research or temporary benchmarking, but must not become mandatory runtime dependencies without a new, explicit architecture decision.

Model weights can also contain learned behavioral constraints. Removing a provider API does not guarantee that a model will never decline a request. Project Freedom should select and evaluate model assets transparently, and must not promise that any model is refusal-free or unrestricted.

## Required architecture

- **Project Freedom Core:** provider-neutral, platform-neutral orchestration, memory, policy, permissions, task planning, validation, and capability contracts.
- **Owned inference runtime:** Project Freedom-controlled model loading and execution, with device-specific backends behind an internal interface. A backend is not considered owned merely because it runs locally.
- **Capability modules:** first-party implementations with explicit input/output schemas, readiness checks, permissions, cancellation, progress, resource estimates, and tests.
- **Platform adapters:** narrow wrappers for OS/hardware functions. They do not decide what the assistant should do or silently transmit user data.
- **Optional connectivity layer:** web access, sync, and external service adapters are isolated, disabled by default in independence mode, and removable without breaking offline core chat or local capabilities.

## Dependency review checklist

Before adding a dependency, answer all of these in its pull request:
- Is it required at runtime, build time, or only for development/testing?
- Does it execute inference, own orchestration, or make task-policy decisions?
- Can it refuse, rate-limit, disable, or remotely change a core capability?
- Does it send prompts, files, images, metadata, or telemetry off-device?
- Can Project Freedom operate without its account, endpoint, or service?
- Is the license compatible with the intended distribution?
- Is there a first-party implementation or a narrower OS/hardware API?
- What is the removal and migration path?
- Does offline testing prove the capability works without the dependency?

A dependency that violates the hard rules must be rejected for the core path. Research prototypes must be clearly isolated and must not leak into production dependency manifests.

## Migration order

1. Keep the existing provider-neutral contracts and strengthen them so independence mode cannot select hosted or third-party AI adapters.
2. Inventory every model, SDK, agent framework, API, hosted endpoint, and external runtime currently present. Mark each as first-party, OS/hardware boundary, optional adapter, development-only, or removal candidate.
3. Build and test the Project Freedom-owned inference runtime behind an internal interface. Do not add a third-party AI framework as a permanent application dependency to accelerate this step.
4. Port text generation first, then image understanding, OCR/document processing, speech, image generation, video, and code execution as separate capability modules.
5. Require offline acceptance tests, network-egress tests, dependency/license review, and hardware/resource benchmarks for each module.
6. Retire temporary adapters only after equivalent first-party functionality is verified. Keep optional connectors isolated from the core.

## Acceptance criteria

- Airplane-mode operation supports local conversation, memory, planning, and every capability advertised as offline.
- Independence mode cannot resolve a hosted or third-party AI adapter, even if one is registered.
- Removing external AI credentials and applications does not disable the core.
- Network traces show no third-party AI or agent-service traffic in independence mode.
- Model downloads are explicit, license-reviewed, and managed by Project Freedom.
- Every capability has a local end-to-end test on its declared hardware profile.
- Model/runtime failures are reported honestly; no implicit vendor fallback occurs.
- The project can replace model assets or device backends without rewriting orchestration, memory, or permission logic.

## Current implementation status

This decision defines the target and review gate; it does not claim the current application already meets it. The repository still contains optional integrations and hosted capabilities, including PocketPal, Memoh, Firebase-backed features, Cloudflare Workers AI, and hosted image generation. Existing local inference paths also use external runtime software. These must be inventoried and progressively isolated or replaced. Until the owned runtime and offline acceptance suite are complete, Project Freedom must describe itself as an in-progress local-first system, not a fully independent offline AI.
