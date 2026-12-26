# Project Freedom-owned local media engine

## Goal

Image and video-scene generation must run inside Project Freedom's own process/runtime on user-owned hardware. The app must not require ComfyUI, a hosted image API, a third-party agent, or another AI application. Model weights may be downloaded once from their published repositories, then stored and used locally; inference prompts and generated assets must not be sent to an inference provider.

The engine is a library/runtime dependency embedded and managed by Project Freedom, not a separate user-installed app. The Project Freedom UI, permission model, content policy, model selection, download manager, and output handling remain authoritative.

## Candidate engine stack

### Windows desktop

Evaluate and pin stable-diffusion.cpp as the desktop inference engine:

- Upstream source: https://github.com/leejet/stable-diffusion.cpp
- Upstream license: MIT; preserve its license and all bundled third-party notices.
- Pure C/C++, no Python runtime, and supports CPU, CUDA, Vulkan, Metal, SYCL and OpenCL backends.
- Its sd-server exposes an OpenAI-compatible image API (POST /v1/images/generations, POST /v1/images/edits) and a native async API.
- The upstream release publishes Windows CPU, Vulkan and CUDA binaries with SHA-256 asset digests. Project Freedom must pin an exact release/commit and verify the binary digest before packaging or execution.

Initial Windows packaging target: Vulkan-capable sd-server with a CPU-compatible fallback where the release supports it. Do not bundle the several-hundred-megabyte CUDA runtime by default. Detect available hardware and select a supported backend without requiring the user to install a separate image-generation application.

Project Freedom launches and supervises the engine as a managed child process. Bind it to loopback only; never expose its own Web UI or API directly to the LAN. The desktop runtime is the only network-facing interface and proxies requests after validating the owner/device credential and image.generate scope.

### Native iOS

Evaluate Mirage as the native Swift/Metal integration layer:

- Upstream source: https://github.com/haplollc/Mirage
- Upstream package license: MIT; it embeds stable-diffusion.cpp and ggml, both MIT.
- Its published package targets iOS 17+, macOS 14+, and uses GGUF diffusion models with Metal.
- The framework and model weights are downloaded/built separately; pin the source commit and verify the XCFramework asset digest. Preserve all notices.
- Mirage's own documentation warns that upstream model support does not guarantee every model/component bundle is mobile-compatible. Test the exact model, component set, device memory, cancellation, and thermal behavior before enabling it.

The native app should prefer on-device inference when the hardware can meet the model's memory/performance budget. Otherwise it may offer the user's paired Project Freedom desktop as an explicitly selected local execution host. It must not silently route to a hosted image provider.

## Initial model candidate

Evaluate Tongyi-MAI/Z-Image-Turbo as the first model candidate:

- Model card: https://huggingface.co/Tongyi-MAI/Z-Image-Turbo
- The model card declares Apache-2.0 for the model repository.
- The model is a 6B-parameter family; quantization and required text-encoder/VAE components materially affect memory and quality.
- Do not treat the main model's license as covering every dependency automatically. Audit the exact diffusion weights, text encoder, VAE/TAE, tokenizer, quantized conversion, and any redistributed binary separately before shipping a model recipe.
- Keep weights out of the installer. Use a Project Freedom model manager to display the exact download size, source, checksum, license, hardware requirements, and disk requirement before a user starts a download. Verify each asset and store it in the local model directory.

The initial candidate is not a final device recommendation. Hardware detection must select a model/quantization that fits available RAM/VRAM and report when only a slower CPU path is available.

## Data flow and trust boundaries

1. The user chooses a local model recipe in Project Freedom.
2. Project Freedom downloads the model components directly to the local model directory and verifies pinned SHA-256 digests.
3. The managed engine loads the selected model on the local device.
4. Image prompts and reference inputs remain on the device/desktop. The engine has no inference-provider credentials and no remote inference fallback.
5. Project Freedom applies its own versioned content policy before dispatch and validates outputs before exposing them to the user.
6. For native iPhone-to-desktop generation, the app uses a certificate-pinned desktop connection and a scoped image.generate device permission. The desktop owner approves that scope explicitly.
7. The engine is stopped/unloaded when idle or when the memory budget requires it. Cancellation reaches the active generation job.

The engine's built-in UI, model manager, external network access, and public listen interfaces are not exposed to users. Project Freedom owns the interface and controls every request.

## Required implementation milestones

1. **Windows runtime packaging:** pin the upstream release and digest, bundle the engine binaries and notices, detect CPU/Vulkan capability, supervise the process, and bind it to loopback.
2. **Local model manager:** provide a signed/hashed model manifest, model-license notices, download progress, resumable downloads, free-space checks, integrity verification, removal, and offline model inventory.
3. **Desktop API adapter:** expose typed image generation/edit routes through the existing desktop authentication layer; add the image.generate scope and cancellation/status routes.
4. **PWA integration:** add a paired-desktop local image backend with no implicit hosted fallback. Keep hosted Cloudflare and separate ComfyUI adapters off by default and explicitly labeled as optional external integrations.
5. **Native iOS integration:** build the pinned Mirage package/XCFramework, implement model memory checks and cancellation, and route to the paired desktop only when the user chooses.
6. **Freedom-owned policy enforcement:** use the same Project Freedom policy contract before generation and before displaying output. A model or engine cannot supply, change, or bypass policy decisions.
7. **Acceptance testing:** verify offline generation after model download, no external inference requests, no external ComfyUI requirement, no LAN exposure of the engine API, correct license notices, repeatability, cancellation, memory recovery, and honest low-hardware behavior.

## Current status

- Hosted Cloudflare image generation is disabled by default and requires explicit opt-in.
- The separate ComfyUI adapter remains off by default and is a temporary compatibility option, not the target architecture.
- The Windows stable-diffusion.cpp and iOS Mirage integrations described here are candidates; they are not yet bundled or enabled in Project Freedom.
- No claim of integrated local image generation should be made until the model manager, managed engine, Freedom-owned policy checks, and offline acceptance tests pass.
