# Project Freedom

An iPhone-first personal AI assistant prototype.

## Current build
- On-device chat using WebLLM and Qwen 2.5 0.5B Instruct.
- Browser downloads model weights and runs inference locally with WebGPU where supported.
- Local notes are included as chat context; recent chat history is stored in browser storage.
- No hosted AI account or API key is required.
- Initial download is large and requires Wi-Fi, storage, and compatible browser/device.

## Try it
Open the GitHub Pages app in a WebGPU-capable browser, choose **Load local AI**, and wait for download/initialization. Keep the page open. If WebGPU is unavailable or memory is insufficient, inference may not run on that device.

## Automated tests

Run `npm test` with Node.js 22 or newer to execute the background-agent API regression tests. GitHub Actions runs the suite on pushes and pull requests.

## Background agent foundation

A separate Cloudflare Worker and Durable Object service has been scaffolded under `backend/`. It includes persistent approval-required task records and a scheduled five-minute heartbeat. It is **not deployed yet**: a Cloudflare account and three GitHub Actions secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `FREEDOM_API_TOKEN`) must be configured first. See [`backend/README.md`](backend/README.md) for setup. The current service does not yet include an AI planner or task executor, so it cannot autonomously complete queued tasks yet.

## Not connected yet
Web search, image generation, email, file access, and iPhone actions are not implemented. The assistant is instructed not to claim it can perform them. Future consequential actions require a separate approval and permission system.

## iOS limits
A PWA cannot freely control other iPhone apps or access private app data. Native integrations must use supported Apple APIs, Shortcuts, App Intents, and explicit permissions.
