# Memoh upstream source

Project Freedom tracks the upstream Memoh agent runtime as a Git submodule at `vendor/memoh`.

- Upstream: https://github.com/felinics/Memoh
- Pinned revision: `cf00437571918804e736046597489c1fa6841f34` (release v1.0.3)
- License: GNU Affero General Public License v3.0 (AGPL-3.0)

## Checkout

Clone with submodules:

```sh
git clone --recurse-submodules https://github.com/NappyHammer/project-freedom.git
```

For an existing checkout:

```sh
git submodule update --init --recursive
```

The submodule keeps upstream history and license notices intact; it does not duplicate or rewrite upstream files. The GitHub Pages PWA does not build or execute Memoh. This is a source-integration milestone only, not a working runtime connection.

## Why a pinned submodule

Memoh is a full Go/Vue server platform with PostgreSQL, Qdrant, isolated workspace runtimes, and its own deployment requirements. A submodule lets us inspect and selectively adapt real upstream code without dumping the entire monorepo into the PWA or silently taking a moving upstream branch. Upgrade the pin only after reviewing upstream changes and license implications.

## Next integration stages

1. Review the upstream agent application, model-provider, tool execution, and approval flows at the pinned revision.
2. Decide whether to run Memoh as a separate backend service or build a supported embedded integration; the current PWA/Cloudflare scaffold cannot host its Go runtime.
3. Add a narrow authenticated Freedom API facade and contract tests.
4. Connect the iPhone PWA to that facade without exposing provider credentials or Memoh session tokens.
5. Verify real chat, task persistence, and action approval end-to-end before marking them available.

Never treat model-generated tool calls as user approval. Consequential external actions must be approved by the user for the exact operation and parameters.
