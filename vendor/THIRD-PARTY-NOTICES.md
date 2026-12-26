# Third-party notices for the bundled WebLLM runtime

The generated runtime bundles include or are built with the following pinned packages from the WebLLM v0.2.89 lockfile.

| Package | Locked version | License | Notes |
|---|---:|---|---|
| `@mlc-ai/web-llm` | 0.2.89 | Apache-2.0 | Upstream license text is included in `WEBLLM-LICENSE.txt`. |
| `@mlc-ai/web-runtime` | 0.28.0-dev2 | Apache-2.0 | Runtime dependency. |
| `@mlc-ai/web-tokenizers` | 0.1.6 | Apache-2.0 | Runtime dependency. |
| `@mlc-ai/web-xgrammar` | 0.1.27 | Apache-2.0 | Runtime dependency. |
| `loglevel` | 1.9.2 | MIT | Runtime dependency; see [upstream license](https://github.com/pimterry/loglevel/blob/master/LICENSE). |
| `@webgpu/types` | 0.1.71 | BSD-3-Clause | Type definitions used during the upstream build. |
| `@types/chrome` | 0.0.266 | MIT | Type definitions used during the upstream build. |
| `@types/filesystem` | 0.0.36 | MIT | Type definitions used during the upstream build. |
| `@types/filewriter` | 0.0.33 | MIT | Type definitions used during the upstream build. |
| `@types/har-format` | 1.2.16 | MIT | Type definitions used during the upstream build. |
| `tslib` | 2.8.1 | 0BSD | TypeScript helper runtime. |

The exact dependency versions and package integrity metadata are recorded in the upstream `package-lock.json` at the pinned WebLLM commit documented in `docs/WEBLLM-RUNTIME-BUNDLE.md`. Type-only packages are build dependencies and are not expected to be emitted into the browser bundle. The application build does not import a floating CDN version of WebLLM.
