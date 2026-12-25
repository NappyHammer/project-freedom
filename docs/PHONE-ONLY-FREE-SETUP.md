# Free iPhone-only setup

This is the no-hosting, no-subscription path for using Project Freedom with only an iPhone. **Memoh is optional and is not needed for local chat.** Do not create a Memoh Cloud server or enter billing details to use this mode.

## What works without a paid AI service

- Local chat runs a small language model in the browser on the iPhone using WebGPU.
- The default model is SmolLM2 360M. The app also offers a q4f32 compatibility build and a larger Qwen2.5 0.5B model; larger models need more device memory.
- Local notes and recent chat history stay in browser storage.
- No AI-provider account, API key, Memoh account, or cloud-hosting subscription is required for this local-chat path.

## Start on iPhone

1. Open the Project Freedom GitHub Pages app in **Safari**: https://nappyhammer.github.io/project-freedom/
2. Optionally use Safari's Share menu and choose **Add to Home Screen**. This creates a convenient launcher; it does not turn the web app into a signed native iOS app.
3. Open the app and choose **Load local AI**.
4. Start with the default **SmolLM2 360M** model. Allow the initial model download to finish; use Wi-Fi and keep Safari in the foreground.
5. Send a simple test prompt. If the model cannot initialize, try the q4f32 compatibility model. The larger Qwen option may exceed available browser memory on some iPhones.
6. Keep the page open while chatting. iOS can suspend browser tabs and release memory, so this is not an always-running background assistant.

## What to leave disconnected

- **Memoh:** skip account creation and server setup. Its hosted service is not part of this free path.
- **PocketPal:** optional only. Its Local API server may require PocketPal Plus, so do not rely on it as the no-cost option.
- **Cloud AI/provider keys:** do not add one for local chat. A provider API key can incur separate usage charges and is not included with a ChatGPT subscription.
- **Cloud tasks and connectors:** these require a configured and authenticated backend. They are not required for local chat and must not be assumed active just because the local model works.

## Important limits

- WebGPU support, memory headroom, and model performance vary by iPhone and iOS version. Physical-device compatibility has not yet been confirmed for every model.
- Initial model weights require an internet connection. The app shell may be cached, but do not assume every model or feature works offline.
- This mode does not provide continuous background execution, unrestricted control of other iPhone apps, or automatic access to email, calendars, or files.
- The existing backend can run only the cloud features explicitly configured and deployed. External write actions such as sending email, posting, purchases, or modifying third-party files are not implemented as executable actions; approval screens alone do not make them happen.
- The native SwiftUI app is not yet a signed, installable TestFlight release. Use the Safari web app for the current phone-only path.

## Cost rule

Keep the Cloudflare account on its Free plan. Do not enable paid Workers, paid AI inference, a hosted Memoh plan, or any service that asks for billing activation. If a feature presents a payment or upgrade screen, stop and leave that feature disabled.
