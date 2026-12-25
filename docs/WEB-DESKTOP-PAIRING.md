# Browser-to-desktop pairing

The experimental browser client is `/desktop-connect.html`. It pairs the website with the Windows desktop runtime using a separate device credential; it never asks for or receives the desktop owner token.

## Requirements

- A current Project Freedom desktop installer with the browser-pairing routes.
- iPhone and Windows desktop on the same reachable local network.
- Safari must trust the desktop's HTTPS certificate before the browser client can make API requests.
- The desktop runtime currently allows the exact Project Freedom GitHub Pages origin `https://nappyhammer.github.io`. Override with the comma-separated `FREEDOM_DESKTOP_ALLOWED_ORIGINS` environment variable only when intentionally changing the website origin.

## Trust the desktop certificate on iPhone

Browsers cannot implement the native iOS client's certificate pinning. This browser flow therefore relies on iOS system certificate trust, with an explicit out-of-band fingerprint check:

1. On the Windows desktop dashboard, record the complete **Certificate SHA-256** fingerprint.
2. On the iPhone, open Safari and navigate to `https://DESKTOP-LAN-IP:8765/desktop-certificate.cer` (replace the address with one printed by the desktop host). Safari may first show a certificate warning because this is a private self-signed certificate. Do not proceed unless you are physically controlling the trusted desktop and can compare its fingerprint out of band.
3. Compare the certificate's SHA-256 fingerprint with the desktop dashboard/startup value before installing it. If they do not match exactly, stop.
4. If they match, use Safari's certificate/profile installation prompt. Open Settings and install the downloaded Project Freedom Desktop profile.
5. Open **Settings → General → About → Certificate Trust Settings** and enable full trust for the Project Freedom Desktop root certificate. Return to Safari and reload the page.

The desktop certificate is a locally generated root certificate with the server names/IP addresses in its SAN. It is renewed if it expires or no longer covers the machine's current addresses; renewal changes its fingerprint and requires repeating the trust setup. Remove the profile from iPhone Settings when you no longer trust that desktop.

## Pair and use

1. Open the browser client at `https://nappyhammer.github.io/project-freedom/desktop-connect.html`.
2. Enter the desktop's LAN HTTPS address, then tap **Verify HTTPS identity**. Confirm the displayed fingerprint still exactly matches the desktop dashboard.
3. In the Windows dashboard choose **Create pairing code**. Enter its session ID and one-time code on the iPhone.
4. Tap **Request pairing** and approve the pending request on the Windows dashboard. Grant only `chat.use` and `models.list` unless another permission is genuinely needed.
5. The browser claims the one-time credential and exposes the desktop's local models/chat route.

The device credential exists only in the active page's JavaScript memory. Reloading or closing the page clears it; pair again to reconnect. The owner token is never entered on the iPhone.

## Security limits

- The browser does not and cannot pin a TLS certificate using ordinary `fetch`; it relies on iOS trusted-root validation after the manual trust bootstrap.
- CORS is restricted to the configured exact origin. Do not add wildcard origins.
- The desktop must be reachable over the local network. No router port forwarding or public exposure is configured.
- Pairing requests are owner-approved, one-time, short-lived, and receive only the selected scopes.
- This browser client is experimental. Physical iPhone acceptance testing is still required. Native iOS pairing remains the stronger, certificate-pinned client.
