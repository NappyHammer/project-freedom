# PocketPal local provider

Project Freedom can use a model already loaded in PocketPal AI as its main local chat engine. PocketPal exposes an OpenAI-compatible API at `/v1/models` and `/v1/chat/completions`.

## Configure PocketPal on the same iPhone

1. Install/open PocketPal AI and download/load a model that fits the phone's available memory.
2. Open PocketPal's Local API server settings and enable **Serve the loaded model**.
3. Keep the server restricted to the same device. Do not enable LAN access unless you specifically need another trusted device to connect.
4. Set a long random API key in PocketPal.
5. Enable **Allow web apps**. PocketPal blocks browser-origin requests until this option is enabled; turn the server off to change this setting.
6. Copy the server URL shown by PocketPal. In Freedom, open Tools, paste the URL and API key, then choose **Test connection**.
7. Enable **Use PocketPal for the main local chat** and save settings. Keep PocketPal running while using Freedom.

PocketPal's Local API server may require PocketPal Plus. This is a PocketPal product requirement, not a Freedom subscription.

## Security and limitations

- Prefer PocketPal's same-device loopback URL. Freedom accepts HTTP only for localhost/127.0.0.1; other hosts must use HTTPS.
- Do not enable LAN exposure unless required. If enabled, PocketPal can be reachable over Wi-Fi, mobile data, hotspot, and VPN; use an API key.
- Freedom stores the server URL and enabled preference in this browser's local storage. The API key is held in session storage only and is cleared when the browser tab/session storage is cleared or the user disconnects.
- Browser access requires PocketPal's **Allow web apps** option. If a request fails with 403, check that setting.
- This first integration uses non-streaming completions. The Stop button cannot cancel an in-flight PocketPal response; requests are bounded by a three-minute timeout and report a retryable timeout message.
- PocketPal may stop serving when backgrounded or suspended by iOS. Keep it open while chatting; real device behavior must be validated.
- This is a local inference provider only. It does not grant Freedom additional browsing, email, file, or device-control capabilities.
