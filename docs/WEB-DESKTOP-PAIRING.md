# Browser-to-desktop pairing

The preferred browser flow is now hosted entirely by the user's own Windows desktop. The desktop generates the QR code locally and serves the iPhone connection page over its own HTTPS listener. No GitHub Pages page, external QR service, AI provider, analytics endpoint, or third-party app participates in QR pairing.

The iPhone receives a separate, limited device credential. The desktop owner token is never entered into or sent to the iPhone.

## Requirements

- A current Project Freedom desktop installer with local QR pairing support.
- iPhone and Windows desktop on the same reachable local network.
- The iPhone must already trust the Project Freedom desktop root certificate in iOS Certificate Trust Settings.
- The desktop must remain running while the iPhone is paired.

## One-time iPhone certificate trust

The local QR page uses normal iOS HTTPS certificate validation. It does not bypass Safari certificate warnings.

For a new iPhone or a desktop whose certificate has been renewed, complete the trust bootstrap before pairing:

1. On the Windows desktop, open the Project Freedom dashboard and use its desktop certificate/trust-profile links from the local HTTPS host.
2. Install the Project Freedom Desktop Trust profile in iPhone Settings.
3. Open **Settings → General → About → Certificate Trust Settings** and enable full trust for the Project Freedom Desktop root certificate.
4. Return to Safari. If Safari reports a certificate error when opening the desktop QR link, stop and resolve certificate trust; do not bypass the warning or send pairing credentials.

The desktop certificate is generated and held on the user's own computer. It is renewed if it expires or no longer covers the machine's current addresses; renewal changes its fingerprint and requires repeating the trust setup. Remove the profile from iPhone Settings when you no longer trust that desktop.

## Preferred pairing: scan the local QR code

1. Open the Project Freedom desktop dashboard on Windows and unlock it with the desktop owner token.
2. Choose **Create pairing code**. The dashboard creates a short-lived, single-use session and renders a QR code locally using bundled code; no external QR API or website is contacted.
3. Scan the QR code with the iPhone camera. The QR opens `https://<desktop-LAN-address>:8765/connect` directly on the Windows desktop. Both devices must be on the same reachable network.
4. The iPhone page automatically fills the desktop address, session ID, and one-time code. It removes the temporary pairing values from the visible URL immediately after page startup.
5. The page verifies the already-trusted HTTPS certificate, checks that the desktop trust profile embeds the exact certificate bytes, and confirms the live HTTPS identity. No certificate file selection or fingerprint typing is needed after the one-time iOS trust setup.
6. Tap **Request pairing** and approve the pending device on the Windows dashboard. Grant only `chat.use` and `models.list` unless another permission is genuinely needed.
7. The iPhone claims its one-time credential and can use the desktop's local models/chat route.

The QR fragment contains the short-lived session ID, one-time code, and desktop certificate SHA-256 pin. URL fragments are not sent in the initial HTTP request; the page removes the fragment with `history.replaceState` before performing pairing requests. The certificate pin is checked against the certificate and live HTTPS identity before any pairing request. The owner token and permanent device credential are never encoded in the QR. The session expires after five minutes, the code is single-use, failed attempts are limited, and the desktop owner must explicitly approve the device.

## Manual fallback

The hosted `desktop-connect.html` browser page remains available as a fallback when a camera cannot scan the QR code or a local network address is unavailable. That fallback retains the manual certificate fingerprint and profile verification steps. It is not required for the preferred local QR flow.

The device credential exists only in the active page's JavaScript memory. Reloading or closing the page clears it; pair again to reconnect. The owner token is never entered on the iPhone.

## Security limits

- The local page is served by the desktop runtime over HTTPS with a restrictive same-origin Content Security Policy and no third-party scripts.
- The local QR generator is bundled with Project Freedom and its MIT license notice is included in the desktop package.
- The QR flow relies on iOS trusted-root validation; ordinary browser JavaScript cannot independently pin the TLS peer certificate as the native iOS client does.
- No router port forwarding or public exposure is configured.
- Pairing requests are owner-approved, one-time, short-lived, and receive only the selected scopes.
- Physical iPhone acceptance testing is still required. Native iOS pairing remains the stronger, certificate-pinned client.
