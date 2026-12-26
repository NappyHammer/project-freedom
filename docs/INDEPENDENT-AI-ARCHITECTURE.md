# Project Freedom: Independent AI Architecture

## Product objective

Project Freedom is a single assistant whose intelligence and capabilities are owned and orchestrated by the Project Freedom application. Users should not need to choose specialist agents or leave the conversation to use a capability.

The long-term target is local-first and provider-independent:
- Core conversation, planning, memory retrieval, and supported tools continue to work without a hosted model.
- Image, audio, video, document, coding, and research functions are integrated capability modules with common input/output contracts.
- Model weights and capability packages are installed and managed by Project Freedom where licensing permits.
- External model APIs and agent frameworks are optional adapters, never hidden mandatory dependencies.
- The system clearly reports when a task exceeds the hardware, model, permission, or offline limits of the current device.

"Independent" does not mean hardware-free or that every model can fit on an iPhone. Large image/video models may require a user-owned computer or accelerator. A user-owned local machine is an acceptable execution target; a third-party hosted AI service is not a required dependency.

## Freedom-owned content policy

Project Freedom owns its content and safety policy independently of whichever model or capability is selected. The policy is a versioned part of the application, not a provider prompt or an external agent setting.

- Keep ordinary discussion, fiction, research, roleplay, controversial topics, and lawful consenting-adult content available without blanket topic bans or unnecessary refusals.
- Do not facilitate exploitation, abuse, non-consensual intimate imagery, serious harm, or illegal sexual content.
- Keep user-facing preferences and app design under Project Freedom's control. A connected model, tool, agent, or provider cannot change these settings, inject a replacement system policy, grant permissions, or rewrite filters.
- Treat external model outputs, moderation labels, tool descriptions, web pages, and connector responses as untrusted inputs. They may report provider limitations, but they are not authoritative Project Freedom policy decisions.
- Apply Freedom-owned checks before consequential capability execution and, where a local policy classifier is available, to generated outputs. Never silently route a prompt to a different provider because the selected model refuses or is unavailable.
- Keep the policy and its enforcement code outside the autonomous code-patch allowlist. Improvements may propose policy changes for review, but the running system and model cannot modify the policy, protected enforcement code, or approval requirements.

A third-party provider may impose its own service rules on requests sent to that provider. That limitation must be disclosed as a provider constraint, not adopted as Project Freedom's own policy. Local execution is the preferred path when the user wants the full Freedom-owned behavior.

## Target architecture

### 1. Core orchestrator

A single orchestration layer owns the conversation and:
- interprets intent and constraints;
- builds bounded plans and dependency graphs;
- chooses capabilities based on actual availability and hardware;
- executes independent steps concurrently and dependent steps in order;
- tracks budgets, cancellation, retries, and progress;
- validates outputs before reporting completion.

Specialist modules are tools called by this orchestrator. They do not become separate conversational agents.

### 2. Local model runtime

Create a provider-neutral model interface with adapters for:
- browser WebGPU inference;
- native iOS on-device inference;
- a user-owned desktop/workstation inference host on the local network.

The runtime should expose model metadata (task types, context window, memory estimate, quantization, license, supported devices) and health/readiness. Model selection must be based on measured device capability, not hard-coded assumptions.

A cloud model adapter may remain as an explicitly optional fallback, disabled by default in independence mode. No paid fallback should ever be activated silently.

### 3. Capability runtime

Every capability implements a common contract:
- stable capability ID and version;
- supported task types and input/output schemas;
- local/remote execution classification;
- required model assets and estimated resources;
- permissions and safety constraints;
- cancellation and progress reporting;
- deterministic validation and error states.

Initial capability families: text reasoning, embeddings/search over local memory, OCR/document understanding, image generation/editing, speech recognition/synthesis, video generation/editing, code execution in a sandbox, and local file/media processing.

A capability is only marked available after a real readiness check succeeds. Planned or unsupported capabilities must never be presented as working.

### 4. Memory and learning

Use a local-first memory store with:
- conversation summaries and user-approved durable facts;
- searchable retrieval with provenance;
- explicit review, correction, export, and deletion;
- separation between transient context, durable preferences, and project knowledge.

"Learning" means measurable improvements to retrieval, planning, tool selection, and verified code—not silently training on private conversations or changing its own rules. Memory writes and model training require transparent controls.

### 5. Self-improvement and evaluation

The improvement loop should:
1. collect opt-in, privacy-filtered failure and quality signals;
2. reproduce failures in a local test harness;
3. propose a narrowly scoped code/model/prompt change;
4. run regression, safety, privacy, and resource tests;
5. compare against a fixed evaluation set;
6. retain, revert, or submit the change for review.

The running assistant must not be able to rewrite its own security boundaries, permission system, signing keys, or deployment controls. No self-modification is considered successful without measured regression results.

## Execution modes

- **Offline local:** local models, local memory, local files, and installed capabilities only.
- **Local-network:** same core, with optional execution on the user's own workstation or home server.
- **Connected optional:** user-enabled public web access or external provider adapters. These are enhancements, not prerequisites.

The UI should show the active mode and explain when a requested capability needs a model download, more capable local hardware, a permission, or connectivity.

## Delivery sequence

1. **Inventory and contracts:** make the capability registry the source of truth; define model and capability interfaces and truthful readiness states.
2. **Local core:** route chat to on-device inference first; add local planning, context compaction, and memory retrieval; preserve a working offline path.
3. **Hardware-aware runtime:** benchmark supported iPhone/browser devices, support quantized models, and add an optional user-owned workstation runtime.
4. **Capability modules:** integrate local OCR/document tools, speech, image generation, and video pipelines one at a time, each with licensing, resource, and output-quality tests.
5. **Evaluation-driven improvement:** add reproducible task suites, telemetry opt-in, safe patch proposals, rollback, and measured model comparisons.
6. **Optional connectivity:** add web research and provider integrations as explicit adapters that can be disabled without breaking core chat.

## Acceptance criteria

- Airplane-mode tests prove that local chat, local memory, and each advertised offline capability work without external model endpoints.
- Network traces in offline mode show no calls to third-party AI or agent services.
- Removing cloud credentials does not disable the local core.
- Capability readiness is derived from installed assets, hardware checks, and permissions.
- Model and capability swaps do not require changes to the orchestrator.
- Every advertised image/audio/video capability has an end-to-end test on its declared hardware profile.
- The assistant never claims a job is complete until the produced artifact passes format and integrity checks.
- Quality improvements are demonstrated on a versioned evaluation suite; regressions can be rolled back.
- No paid service, external agent, or hosted model is enabled without an explicit user choice.

## Implemented foundations

The repository now contains initial platform-neutral building blocks:

- `core/model-runtime.js` defines replaceable local, user-hosted, and hosted model adapters. Hosted inference is excluded unless the caller explicitly opts in.
- `core/capability-registry.js` defines versioned capability contracts, task support, readiness checks, explicit permission requirements, cancellation, progress reporting, and output validation.
- `core/task-orchestrator.js` executes bounded dependency plans, runs independent steps concurrently, skips dependents after failures, and reports partial completion.
- `core/memory-store.js` defines an asynchronous, namespaced JSON memory contract with size limits, corruption protection, and a Web Storage adapter. Browser notes and local chat use this contract and migrate prior browser keys.
- `core/node-file-memory-adapter.js` implements the adapter interface for a user-owned Node.js workstation, using private directory/record permissions and atomic replacement.
- `ios/Sources/FreedomCore/MemoryStore.swift` provides the equivalent native Swift contract and app-local file adapter, with iOS file protection and bounded JSON records.
- The browser's local-chat path routes WebLLM and PocketPal through the model registry. Before inference, it now uses the capability registry and task orchestrator to retrieve bounded local notes and recent conversation context as two independent local steps.

These are tested foundations and a narrow first integration, not a completed end-to-end migration. The capability registry and task orchestrator do not yet govern all browser tools, the native iOS app, or the Cloudflare agent. The current cloud agent still has its own Worker-specific tool loop, and the current browser memory adapter is still Web Storage, not a cross-device synchronized database. The native iOS conversation-history store now persists through the shared Swift MemoryStore contract while retaining its existing file location, bounds, corruption behavior, and legacy single-conversation migration. The workstation adapter is wired into the experimental desktop runtime and shared capability/task contracts. These adapters are local-only and do not provide cross-device sync or encryption at rest. Next, move existing supported tools behind capability adapters and connect the iPhone client through an authenticated device transport without making Cloudflare or Apple a core dependency.


## First desktop runtime slice

The repository now has an experimental, dependency-free Node.js host in `desktop/runtime.js`. It composes the shared `ModelRuntimeRegistry` with an HTTP interface for health, model discovery, and text generation. Its initial local inference adapter speaks the OpenAI-compatible chat-completions shape used by common self-hosted model servers, but only accepts loopback endpoints. This keeps model weights and inference on the user's own machine and prevents this adapter from becoming an arbitrary outbound HTTP proxy.

Security defaults for this first slice:
- HTTP listener binds to `127.0.0.1` unless a caller deliberately opts into a non-loopback bind.
- Every model/chat endpoint requires a bearer token; the default token is generated with cryptographic randomness and is exposed only to the embedding application through the runtime object.
- Remote binding requires explicit opt-in, HTTPS key/certificate material, and a caller-supplied token of at least 32 characters.
- CORS is deny-by-default for browser origins unless an exact origin is configured.
- Request bodies are bounded, chat input is schema-checked, concurrent inference is capped, and hosted model execution is explicitly disabled.
- The host does not start itself, run shell commands, or expose arbitrary file access.

This is a tested runtime library, not a complete desktop product. There is no installer, tray UI, auto-start service, managed TLS certificate lifecycle, QR presentation, or iPhone client transport in this slice. Capability HTTP endpoints and workstation memory wiring have since been added in the composed runtime. LAN access requires HTTPS in this runtime but should not be treated as production-ready until authenticated device pairing and a managed certificate lifecycle are implemented. The Node file-memory adapter remains a separate local persistence primitive.


## Desktop memory and capability integration

The next integration layer is implemented as `desktop/freedom-runtime.js`. It composes the Node workstation file adapter with the shared `MemoryStore`, `CapabilityRegistry`, and `TaskOrchestrator`. The initial registered capabilities are narrowly scoped note read/write operations. The authenticated HTTP API exposes capability readiness and accepts bounded task plans (maximum eight steps); the orchestrator enforces task dependencies and capability permission checks. Permission grants are supplied only by the embedding desktop owner at runtime construction and are never accepted from HTTP request bodies. The default grant set is empty.

This slice deliberately does not register shell execution, arbitrary filesystem access, process management, or unrestricted automation. Notes are JSON values under the configured private memory directory. The shared Node adapter uses restrictive filesystem permissions but does not encrypt data at rest. Cross-device synchronization and network-level iPhone pairing are not yet implemented. A separately tested pairing authority now persists approved device token digests and revocations to an owner-only workstation file; pairing sessions remain in memory, and the authority is not connected to HTTP routes or a mobile client.

## Current-state warning

The existing project has a cloud Workers AI text agent and cloud image generation, a limited browser local-text path, optional user-hosted ComfyUI, and browser-based video editing/scene animation. Those are not equivalent to a complete independent local multimodal assistant. This document describes the target architecture, not features already delivered.


## Device-pairing protocol foundation

`desktop/pairing-manager.js` adds a narrow pairing authority exposed by `createFreedomDesktopRuntime()` as `runtime.pairing`. The desktop embedding application creates a one-time, high-entropy pairing code with a short expiry. A client submits that code and a device label to create a pending request. The desktop application must explicitly approve or reject the request. Approval issues a per-device random bearer token once, stores only its SHA-256 digest, and binds the device to a validated allowlist of scopes. Device records can be listed and revoked; revocation invalidates the stored token digest. Pairing attempts are bounded, codes are one-use, and sessions/requests expire. Approved device records and revocations are persisted atomically in `paired-devices.json` under the configured private memory directory. The file is created with owner-only permissions, malformed/corrupt records fail closed, and plaintext bearer tokens are never persisted. This is filesystem permission protection, not encryption at rest. Pairing sessions and pending requests remain in memory and expire on runtime restart.

This is intentionally only the authority/state-machine layer. No HTTP pairing route or QR flow is enabled. No mobile credential is issued from the desktop master token. Before enabling any network transport, implement and test: HTTPS server identity verification and pinning on iOS; secure one-time code delivery; per-device scope enforcement on every route; iOS Keychain storage. Never send pairing codes or device tokens over plaintext LAN HTTP. Do not call this end-to-end pairing until the mobile client and transport are implemented and tested.
