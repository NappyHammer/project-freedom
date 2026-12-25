import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDesktopTrustSession } from "../core/desktop-trust-session.js";

const fingerprint = "a".repeat(64);
const endpoint = "https://192.168.1.42:43120";

test("pairing requires a verified certificate and live identity for the exact endpoint", () => {
  const trust = createDesktopTrustSession();
  const epoch = trust.capture();
  assert.equal(trust.canPair(endpoint, fingerprint), false);
  assert.equal(trust.markCertificateVerified(epoch, fingerprint), true);
  assert.equal(trust.hasCertificate(fingerprint), true);
  assert.equal(trust.canPair(endpoint, fingerprint), false);
  assert.equal(trust.markIdentityVerified(epoch, endpoint, fingerprint), true);
  assert.equal(trust.canPair(endpoint, fingerprint), true);
  assert.equal(trust.canPair("https://192.168.1.43:43120", fingerprint), false);
  assert.equal(trust.canPair(endpoint, "b".repeat(64)), false);
});

test("changing trust inputs invalidates an in-flight identity response", () => {
  const trust = createDesktopTrustSession();
  const epoch = trust.capture();
  trust.markCertificateVerified(epoch, fingerprint);
  const identityEpoch = trust.capture();
  trust.invalidate();
  assert.equal(trust.markIdentityVerified(identityEpoch, endpoint, fingerprint), false);
  assert.equal(trust.canPair(endpoint, fingerprint), false);
});

test("a delayed certificate verification cannot restore trust after an input change", () => {
  const trust = createDesktopTrustSession();
  const epoch = trust.capture();
  trust.invalidate();
  assert.equal(trust.markCertificateVerified(epoch, fingerprint), false);
  assert.equal(trust.hasCertificate(fingerprint), false);
});

test("desktop pairing UI invalidates stale checks and enforces the trust gate at submission", async () => {
  const source = await readFile(new URL("../desktop-connect.js", import.meta.url), "utf8");
  assert.match(source, /function invalidateTrustCheck\(\)\{trustSession\.invalidate\(\)/);
  assert.match(source, /trustSession\.markIdentityVerified\(verificationEpoch,checkedEndpoint,expectedFingerprint\)/);
  assert.match(source, /trustSession\.canPair\(endpoint,hex\(\$\("expected-fingerprint"\)\.value\)\)/);
  assert.match(source, /Trust inputs changed during verification/);
});

test("native iOS pairing binds fingerprint confirmation to the inspected endpoint", async () => {
  const source = await readFile(new URL("../ios/App/DesktopPairingView.swift", import.meta.url), "utf8");
  assert.match(source, /@State private var inspectedEndpoint: URL\?/);
  assert.match(source, /@State private var identityCheckID = UUID\(\)/);
  assert.match(source, /guard identityCheckID == checkID, endpointURL == checkedEndpoint else \{ return \}/);
  assert.match(source, /inspectedEndpoint == endpointURL else \{ return \}/);
  assert.match(source, /\.onChange\(of: endpointText\)[\s\S]*?identityCheckID = UUID\(\)/);
  assert.match(source, /TextField\("https:\/\/desktop-address:port", text: \$endpointText\)[\s\S]*?\.disabled\(isWorking\)/);
});
