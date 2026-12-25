# Experimental desktop-to-iPhone pairing

This describes the current protocol foundation. The desktop runtime is still a Node.js library; it is not yet a packaged desktop application, background service, or one-click installer.

## Requirements

- A desktop host running the Project Freedom runtime.
- A TLS certificate whose Subject Alternative Name matches the HTTPS hostname or IP address used by the iPhone.
- A strong owner bearer token (at least 32 characters), kept on the desktop.
- A network path from the iPhone to the desktop.
- The user must be able to compare the certificate fingerprint shown on the iPhone with the fingerprint displayed through a trusted local desktop channel.

Never put the desktop owner token in the iPhone app, a QR code, a pairing code, or a public repository.

## Desktop host setup

An embedding desktop application can create the runtime with HTTPS enabled:

```js
import { readFileSync } from "node:fs";
import { createFreedomDesktopRuntime } from "./desktop/freedom-runtime.js";

const runtime = createFreedomDesktopRuntime({
  memoryDirectory: "/absolute/private/freedom-data",
  host: "0.0.0.0",
  port: 8443,
  allowRemote: true,
  token: process.env.FREEDOM_OWNER_TOKEN,
  tlsOptions: {
    key: readFileSync("/private/path/desktop-key.pem"),
    cert: readFileSync("/private/path/desktop-cert.pem")
  }
});

const address = await runtime.start();

// Display these locally in the desktop owner UI. Do not log the owner token.
console.log("HTTPS endpoint:", `https://<certificate-hostname>:${address.port}`);
console.log("Certificate fingerprint:", runtime.certificateFingerprint);

const session = runtime.pairing.createSession();
// Display the session ID and one-time code through the trusted desktop UI.
console.log("Pairing session:", session.sessionId);
console.log("One-time code:", session.code);
```

The sample uses placeholders for private key and certificate material intentionally. The runtime does not yet generate or rotate certificates. Protect the private key with operating-system file permissions and do not commit it.

## Approve a device

The iPhone first retrieves `GET /v1/security/identity`. That endpoint is intentionally unauthenticated because it sends no secrets; its fingerprint is not trusted until the user compares it with the desktop's locally displayed fingerprint.

After the user confirms the match, the iPhone submits the session ID, one-time code, device name, and a fresh random delivery secret to `POST /v1/pairing/request`. The desktop owner can inspect pending requests with:

```http
GET /v1/pairing/requests
Authorization: Bearer <desktop-owner-token>
```

Approve only the intended device and grant the smallest useful permission set:

```http
POST /v1/pairing/requests/<request-id>/decision
Authorization: Bearer <desktop-owner-token>
Content-Type: application/json

{
  "approved": true,
  "scopes": ["chat.use", "models.list"]
}
```

A permission set must contain at least one supported scope. The approval response returns device metadata only. It does not return the mobile credential. The iPhone proves possession of its random delivery secret at `POST /v1/pairing/claim`; the desktop returns the credential only to that proof-holder, once. The iPhone stores the credential in Keychain.

## Device scopes and revocation

Available scopes currently include:

- `chat.use`
- `models.list`
- `capabilities.list`
- `capabilities.run`
- `memory.notes.read`
- `memory.notes.write`

The desktop owner can inspect and revoke devices through the in-process pairing manager:

```js
const devices = runtime.pairing.listDevices();
runtime.pairing.revoke("<device-id>");
```

A device token is stored on the desktop only as a SHA-256 digest. Revocation invalidates the token immediately. Removing a device from the iPhone deletes its local Keychain item but does not revoke the desktop credential; perform both operations when retiring a device.

## Security boundaries and current gaps

- Pairing endpoints reject plaintext HTTP. Do not disable TLS validation or bypass the fingerprint comparison.
- The fingerprint bootstrap connection is unverified by design; it is safe only because no credential is sent before the user compares the fingerprint against a trusted desktop display.
- The iPhone then pins the exact leaf-certificate SHA-256 and performs trust evaluation before sending pairing secrets.
- Pending sessions and requests are in memory and are lost if the desktop runtime restarts. Approved device digests and scopes persist in the private desktop data directory.
- The desktop runtime does not yet provide a graphical pairing dashboard, QR presentation, managed certificate generation/rotation, a packaged installer, or automatic discovery.
- The iPhone pairing flow has not yet been acceptance-tested against a physical workstation and iPhone. Simulator compilation is not physical-device validation.
