/**
 * Tracks which exact certificate and HTTPS endpoint have been verified.
 * Every user-visible trust-input change invalidates outstanding async checks.
 */
export function createDesktopTrustSession() {
  let revision = 0;
  let certificateFingerprint = "";
  let verifiedEndpoint = "";
  let verifiedFingerprint = "";

  return Object.freeze({
    invalidate() {
      revision += 1;
      certificateFingerprint = "";
      verifiedEndpoint = "";
      verifiedFingerprint = "";
      return revision;
    },
    capture() {
      return revision;
    },
    hasCertificate(fingerprint) {
      return !!fingerprint && fingerprint === certificateFingerprint;
    },
    markCertificateVerified(epoch, fingerprint) {
      if (epoch !== revision || !/^[a-f0-9]{64}$/.test(fingerprint || "")) return false;
      certificateFingerprint = fingerprint;
      verifiedEndpoint = "";
      verifiedFingerprint = "";
      return true;
    },
    markIdentityVerified(epoch, endpoint, fingerprint) {
      if (epoch !== revision || !endpoint || !fingerprint ||
          fingerprint !== certificateFingerprint) return false;
      verifiedEndpoint = endpoint;
      verifiedFingerprint = fingerprint;
      return true;
    },
    canPair(endpoint, fingerprint) {
      return !!certificateFingerprint && endpoint === verifiedEndpoint &&
        fingerprint === verifiedFingerprint && fingerprint === certificateFingerprint;
    }
  });
}
