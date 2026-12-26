import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("desktop QR pairing is generated locally and carries only one-time session details", async () => {
  const [dashboard, html, script, manager, qr] = await Promise.all([
    read("./dashboard.js"),
    read("./dashboard.html"),
    read("./../desktop-connect.js"),
    read("./pairing-manager.js"),
    read("./qrcode.js")
  ]);
  assert.match(html, /src="\/qrcode\.js"/);
  assert.match(dashboard, /new QRCode\(qrRoot/);
  assert.match(dashboard, /target\.pathname = "\/connect"/);
  assert.ok(dashboard.includes('target.hash = "pair=" + result.sessionId + "." + result.code + "." + certificateFingerprint;'));
  assert.match(dashboard, /freedomDesktopConnectAddresses/);
  assert.match(script, /history\.replaceState\(null,"",location\.pathname\+location\.search\)/);
  assert.match(script, /consumeQrPairingFragment/);
  assert.match(script, /verifyLocalDesktopTrust/);
  assert.ok(script.includes("parts.length!==3"));
  assert.ok(script.includes("expectedQrFingerprint=hex($(\"expected-fingerprint\").value)"));
  assert.ok(script.includes("actual!==expectedQrFingerprint"));
  assert.match(script, /desktop-certificate\.cer/);
  assert.match(script, /desktop-trust\.mobileconfig/);
  assert.match(script, /markIdentityVerified/);
  assert.match(manager, /DEFAULT_SESSION_TTL_MS = 5 \* 60 \* 1000/);
  assert.match(qr, /QRCode/);
  assert.doesNotMatch(dashboard, /https?:\/\//);
});

test("desktop QR pairing page is hosted by the desktop, not a third-party QR endpoint", async () => {
  const [runtime, html, dashboard] = await Promise.all([
    read("./runtime.js"),
    read("./../desktop-connect.html"),
    read("./dashboard.html")
  ]);
  assert.match(runtime, /url\.pathname === "\/connect"/);
  assert.match(runtime, /CONNECT_HTML/);
  assert.match(runtime, /content-security-policy/);
  assert.match(html, /No outside AI or QR service participates/);
  assert.match(dashboard, /No external website or QR service is used/);
});
