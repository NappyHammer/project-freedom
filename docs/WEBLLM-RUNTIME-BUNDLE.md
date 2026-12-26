# Pinned WebLLM runtime bundle

Project Freedom builds and serves the WebLLM JavaScript runtime from its own origin instead of importing executable runtime code from a CDN.

## Supply-chain pin

- Upstream: [mlc-ai/web-llm](https://github.com/mlc-ai/web-llm)
- Package version: `0.2.89`
- Exact source commit: `df83db6cb05bd78daf0cb1afd8c5da550c4a7c6e`
- Dependency resolution: the upstream `package-lock.json` at that commit
- License: Apache-2.0; see `vendor/WEBLLM-LICENSE.txt`

The build script checks the exact Git commit and package version before installing dependencies or building. It then bundles the runtime and worker into same-origin assets and writes SHA-256 hashes to `webllm-bundle-manifest.json`. Regression tests verify both hashes.

## Build

Run:

```sh
npm run build:webllm
npm test
```

The build clones the pinned upstream commit into `.build/web-llm`, runs `npm ci` against its committed lockfile, builds its library, and bundles the main runtime and worker. To use an already checked-out copy of the exact commit, set `FREEDOM_WEBLLM_SOURCE_DIR`; the build still verifies its commit SHA and version.

GitHub Pages and regression-test workflows run this build before publishing or checking the precache manifest. Generated bundles are build artifacts, not hand-edited source files.

## Offline boundary

The JavaScript runtime and worker are hosted and precached by Project Freedom. WebLLM still needs to fetch the selected model weights and model-specific runtime libraries on first use unless those assets are already cached. Those model assets are not represented as bundled application code. This change removes the CDN dependency for executable WebLLM JavaScript; it does not claim that a first-time model download works without network access.

## Updating WebLLM

A version update must deliberately change the package version and full source commit in `scripts/build-webllm.mjs`, review the upstream lockfile and license, rebuild both bundles, and pass the SHA-256 and application regression tests. Do not replace the pinned import with a floating CDN URL.
