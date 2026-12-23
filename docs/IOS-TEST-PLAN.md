# iPhone test plan

This is a manual test checklist for the current draft branch. It is not evidence that the app has already passed on a physical iPhone.

## Before testing

- Use iOS 26 or later and the latest Safari.
- Open the published Project Freedom page in Safari, not an embedded in-app browser. The updated draft branch is not live until the PR is merged and a Pages deployment is authorized.
- Use Wi-Fi and keep the page in the foreground during the first model download.
- Confirm that Safari has enough free device storage. The default SmolLM2 360M model has a catalogued GPU-memory requirement of about 376 MB; Qwen2.5 0.5B is about 945 MB. These are model estimates, not guarantees of iPhone compatibility.

## Local model

1. Open the Chat view and leave the default **SmolLM2 360M · iPhone-friendly** selected for the first test. It is smaller and less capable than Qwen2.5 0.5B.
2. Tap **Load local AI**.
3. Confirm that WebGPU adapter checking starts, then model initialization/download progress appears.
4. Wait for the status to say the model is ready.
5. Send: \`Reply with exactly: FREEDOM LOCAL TEST PASSED\`.
6. Confirm that text appears progressively rather than only after the whole answer is finished.
7. Start a longer response and tap **Stop**. Confirm generation stops and the send control becomes available again.
8. Open Memory, save a harmless test note such as \`My test color is blue\`, then ask the model what the test color is.
9. Refresh the page and confirm saved chat history and notes still appear.
10. Tap **Unload model**. Confirm the status reports that the model is unloaded and the Load button becomes available.
11. Load the model again and confirm chat still works.

## Memoh connection (development bootstrap only)

Use only a Memoh server you trust. The current direct browser sign-in is not production-grade; the upstream WebSocket authentication token is placed in the URL and may appear in infrastructure logs.

1. Create a Memoh bot and paste in \`docs/PROJECT-FREEDOM-MEMOH-INSTRUCTIONS.md\`.
2. Ensure the bot requires approval for every external tool; do not enable auto-allowed external actions.
3. Connect using the Memoh API base URL configured by your server operator.
4. Select the bot, create or select a session, and send a harmless message.
5. If the server emits a tool approval, confirm the approval UI displays it and that approve/reject sends a one-time decision.
6. If the server requests user input, test a text response and a selection response.
7. Test Stop only with a harmless, read-only request.
8. Disconnect and confirm the password field and session token are cleared.

The approval checkbox is only a user attestation. It does not enforce Memoh's server-side tool policy. Do not use the bootstrap for sensitive accounts or production work.

## What is not a pass yet

- The Cloudflare task API is a single-user prototype and has no planner or executor.
- No real iPhone/WebGPU run, live Memoh sign-in, or live Memoh end-to-end test has been completed by the project maintainers.
- Web search, image generation, email, file access, arbitrary iPhone app control, and durable autonomous task execution are not implemented in the current PWA.

## Report a failure

Record the iOS version, browser, the exact status/error text, which step failed, and whether it happened before or after the model began downloading. Do not share passwords, session tokens, API keys, or screenshots that expose private account data.
