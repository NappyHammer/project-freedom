# Desktop host and iPhone pairing

The repository includes a Node.js desktop host, browser-based owner dashboard, HTTPS certificate manager, per-device permission scopes, and an iPhone pairing client.

## Requirements

- For manual development launch: Node.js 22 or later and OpenSSL on PATH.
- For the packaged Windows installer: no separate Node.js or OpenSSL installation is required; both runtimes are bundled.
- iPhone and desktop on a mutually reachable network.
- A compatible local OpenAI-compatible inference endpoint configured for the desktop runtime. The current adapter may use a separate local model process; Project Freedom-managed bundled inference is still under development.
- An operating-system firewall rule allowing the desktop host if prompted.

## Start the desktop host

From the repository root:

```sh
npm run desktop:start
```

The launcher creates `~/.project-freedom` (the current user's home directory on Windows), generates a private self-signed RSA certificate, and creates a random owner token. The private key and owner token are stored with owner-only file permissions. On the packaged Windows app, the owner token is shown in a one-time dialog on first launch and is saved in `owner-token`; do not share it or commit it.

The launcher binds HTTPS on port 8765. Set `FREEDOM_DESKTOP_PORT` to choose another port.

On POSIX systems, the launcher applies owner-only directory and key/token file modes. On Windows, Node.js cannot set full NTFS ACLs; protection relies on the current user's home-directory ACLs, so keep the Windows account profile private. If the certificate must be regenerated because it is expiring or no longer covers a current network address, its fingerprint changes and iPhones must be paired again. The Windows tray app opens the local dashboard automatically; the activity log records localhost/LAN URLs, the certificate SHA-256 fingerprint, and the owner-token file path. It does not alter firewall settings, configure router port forwarding, or bypass platform permissions.

The certificate SAN includes localhost and the machine's current network addresses. It is renewed automatically when nearing expiry or when a new local address is not covered. The certificate manager uses the OpenSSL executable with fixed arguments (no shell) and stores the private key in the private TLS directory.

## Owner dashboard

Open the localhost HTTPS URL printed by the launcher and enter the owner token. The dashboard:

- Creates one-time pairing sessions.
- Displays the exact certificate fingerprint and one-time session code.
- Lists pending device requests and lets the owner approve or reject them.
- Lets the owner choose the minimum permission scopes for each device.
- Lists paired devices and revokes device credentials.

The owner token is held only in the active browser tab and is not saved to browser storage. The dashboard is served locally with a restrictive Content Security Policy and no-store responses.

## Pair an iPhone

1. Unlock the desktop dashboard and choose **Create pairing code**. The dashboard generates the QR code locally.
2. In Project Freedom on iPhone, open **Connect desktop** from the app menu and tap **Scan desktop QR code**.
3. Scan the QR displayed by Windows. The app fills the private-LAN HTTPS endpoint, one-time session ID, one-time code, and certificate SHA-256 pin automatically.
4. The app reads the desktop's public identity endpoint and compares it with the fingerprint carried in the QR. Pairing remains disabled if they differ.
5. Tap **Pair this iPhone**. The iPhone submits a fresh random secret over the certificate-pinned HTTPS connection.
6. Approve the pending request on the desktop and select only the permissions that device needs, including `chat.use` and `models.list` for local chat.
7. The iPhone claims its credential once and stores it in Keychain with `WhenUnlockedThisDeviceOnly` accessibility.

The manual endpoint/session/code/fingerprint form remains available when scanning is unavailable. QR pairing accepts only private IPv4 desktop addresses; if the desktop cannot advertise one, use the manual fallback.

The desktop stores only a digest of each device credential. Revoking a device in the dashboard immediately invalidates its token. Removing a device from iPhone deletes only its local Keychain item; revoke it in the dashboard as well when retiring or losing a device.

## Permission scopes

Supported scopes include `chat.use`, `models.list`, `capabilities.list`, `capabilities.run`, `memory.notes.read`, and `memory.notes.write`. The desktop grants only explicitly selected scopes. No paired device receives the desktop owner token.

## Security boundaries and limitations

- The fingerprint endpoint sends no secrets and is initially read without trusting the certificate. In QR mode, the scanned out-of-band pin is compared automatically; manual mode still requires the user to compare the fingerprint against the trusted desktop display.
- After confirmation, the iPhone pins the leaf-certificate SHA-256 and evaluates the certificate for the requested endpoint before sending pairing secrets.
- Pairing routes require HTTPS. No HTTP fallback is allowed.
- Pairing sessions and pending requests are in memory and expire; restarting the desktop host invalidates in-progress pairings. Approved device records persist in the private data directory.
- The Windows x64 installer is built by the `Windows desktop installer` GitHub Actions workflow and is published as a short-lived workflow artifact (not a public release). It installs a private per-user copy of Node.js and OpenSSL, creates Start Menu and desktop shortcuts, and launches a small system-tray controller. The controller runs the host without a terminal window, opens the local dashboard, offers an activity log, and stops the host when you choose **Stop Project Freedom** from its tray menu. It is a user-session app, not a Windows service or automatic-start background daemon; firewall permission may be needed.
- A self-signed certificate is used by default. The iPhone's explicit fingerprint comparison is the trust bootstrap; do not bypass it.
- Physical iPhone-to-PC acceptance testing still requires a real workstation and iPhone on a reachable network. Simulator build success is not physical-device validation.


## Windows installer build

The repository workflow `.github/workflows/desktop-windows-installer.yml` runs the regression suite, stages the Node.js 22 runtime and OpenSSL alongside the desktop/core modules, compiles the Windows tray controller, and builds a per-user installer with Inno Setup. It can run automatically for relevant branch changes or be started manually from GitHub Actions. Download the `ProjectFreedom-Windows-x64-Installer` artifact from the completed workflow run; artifacts expire after 14 days. This build is not a signed public release. The installer does not install a model, change firewall/router settings, or configure automatic background startup.
