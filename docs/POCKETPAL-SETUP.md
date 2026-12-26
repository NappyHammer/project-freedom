# PocketPal local provider

Project Freedom can use a model already loaded in PocketPal AI as its main local chat engine. PocketPal exposes an OpenAI-compatible API at `/v1/models` and `/v1/chat/completions`.

## Browser/PWA support on iPhone

The browser provider is best-effort, not a guaranteed iPhone Safari connection. Freedom is served over HTTPS while PocketPal's same-device API commonly uses plain HTTP loopback. Safari/WebKit security policy, local-network protections, app lifecycle, and PocketPal's server binding can prevent that request even when the URL works inside PocketPal itself. The **Test connection** action is the only reliable way to establish whether the current browser/device combination can reach it.

For iPhone use, prefer the native Project Freedom iOS app's PocketPal adapter: it calls the local API directly from the app, stores the API key in Keychain, and avoids browser-origin CORS. It still depends on PocketPal keeping its server active; iOS may suspend PocketPal when it is backgrounded. If the connection is unavailable, use Freedom's built-in local WebGPU model instead. Neither path should silently fall back to cloud inference when local mode is selected.

## Configure PocketPal in the browser/PWA

1. Install/open PocketPal AI and download/load a model that fits the phone's available memory.
2. Open PocketPal's Local API server settings and enable **Serve the loaded model**.
3. Keep the server restricted to the same device. Do not enable LAN access unless you specifically need another trusted device to connect.
4. Set a long random API key in PocketPal.
5. Enable **Allow web apps**. PocketPal blocks browser-origin requests until this option is enabled; turn the server off to change this setting.
6. Copy the server URL shown by PocketPal. In Freedom, open Tools, paste the URL and API key, then choose **Test connection**. A successful test on one browser does not guarantee Safari/PWA reachability on iPhone.
7. Enable **Use PocketPal for the main local chat** and save settings. Keep PocketPal in the foreground while using Freedom.

PocketPal's Local API server may require PocketPal Plus. This is a PocketPal product requirement, not a Freedom subscription.

## Security and limitations

- Prefer PocketPal's same-device loopback URL. Freedom accepts HTTP only for localhost/127.0.0.1; other hosts must use HTTPS.
- Do not enable LAN exposure unless required. If enabled, PocketPal can be reachable over Wi-Fi, mobile data, hotspot, and VPN; use an API key.
- Freedom stores the server URL and enabled preference in this browser's local storage. The API key is held in session storage only and is cleared when the browser tab/session storage is cleared or the user disconnects.
- Browser access requires PocketPal's **Allow web apps** option. If a request fails with 403, check that setting.
- This first integration uses non-streaming completions. The Stop button cannot cancel an in-flight PocketPal response; requests are bounded by a three-minute timeout and report a retryable timeout message.
- PocketPal may stop serving when backgrounded or suspended by iOS. Keep it in the foreground while chatting; real device behavior must be validated.
- A secure PWA calling a plain-HTTP loopback API is subject to Safari/WebKit browser security policy. Do not treat a valid URL or a desktop-browser success as proof that the iPhone PWA can connect.
- This is a local inference provider only. It does not grant Freedom additional browsing, email, file, or device-control capabilities.

## Configure PocketPal in the native iOS app

The native SwiftUI app now supports the same OpenAI-compatible local API:

1. In PocketPal, enable **Serve the loaded model** and set a strong API key.
2. Keep PocketPal's Local API server running on the same iPhone.
3. In Project Freedom, open **Settings**, enter the server URL shown by PocketPal, and enter the API key.
4. Choose **Save API key securely**, then **Test PocketPal connection**. Freedom should report the loaded model.
5. Enable **Use PocketPal for chat**. The Chat tab shows when it is using the local provider.

The native app stores the API key in iOS Keychain with device-only accessibility. The server URL and provider preference are stored as app preferences. HTTP is allowed only for loopback addresses such as `127.0.0.1` or `localhost`; other hosts must use HTTPS. The app does not silently send chat to the cloud if PocketPal is unavailable. Turn off the local-provider toggle to return to the authenticated cloud chat.

The native provider has not yet been tested against a running PocketPal server on a physical iPhone. This is the preferred iPhone integration path, but it remains unverified until a physical-device test confirms connection, chat completion, app switching, and recovery after PocketPal is suspended. Keep PocketPal active while using local chat.
