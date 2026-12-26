import SwiftUI
import UIKit
import FreedomCore

struct DesktopPairingView: View {
    var onDevicePaired: ((PairedDesktopDevice) -> Void)? = nil
    @State private var endpointText = ""
    @State private var sessionID = ""
    @State private var pairingCode = ""
    @State private var deviceName = UIDevice.current.name
    @State private var fingerprint: String?
    @State private var fingerprintConfirmed = false
    @State private var qrFingerprint: String?
    @State private var qrEndpointText = ""
    @State private var isScanningQR = false
    @State private var inspectedEndpoint: URL?
    @State private var identityCheckID = UUID()
    @State private var devices: [PairedDesktopDevice] = []
    @State private var isWorking = false
    @State private var statusMessage: String?
    @State private var errorMessage: String?

    private let store = KeychainDeviceCredentialStore()
    private let client = DesktopPairingClient()

    var body: some View {
        Form {
            Section("Connect to your desktop") {
                Button { isScanningQR = true } label: {
                    Label("Scan desktop QR code", systemImage: "qrcode.viewfinder")
                }
                TextField("https://desktop-address:port", text: $endpointText)
                    .disabled(isWorking)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    .autocorrectionDisabled()
                TextField("Desktop pairing session ID", text: $sessionID)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                SecureField("One-time pairing code", text: $pairingCode)
                TextField("This device's name", text: $deviceName)
                Button("Inspect desktop identity") {
                    Task { await inspectDesktop() }
                }
                .disabled(isWorking || endpointURL == nil)
            }

            if let fingerprint {
                Section("Verify desktop identity") {
                    Text(fingerprint)
                        .font(.system(.footnote, design: .monospaced))
                        .textSelection(.enabled)
                    if qrEndpointText == endpointText, let qrFingerprint {
                        Text("This certificate pin came from the desktop's locally generated QR code. Pairing is enabled only if the live HTTPS identity matches it.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        Label(fingerprintConfirmed ? "QR certificate pin verified" : "Verifying QR certificate pin…", systemImage: fingerprintConfirmed ? "checkmark.shield.fill" : "hourglass")
                            .foregroundStyle(fingerprintConfirmed ? .green : .secondary)
                    } else {
                        Text("This fingerprint was retrieved over an unverified connection. Compare every character with the fingerprint displayed locally by your desktop before trusting it.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        Button(fingerprintConfirmed ? "Desktop identity verified" : "I compared and verified this fingerprint") {
                            fingerprintConfirmed = true
                        }
                        .disabled(fingerprintConfirmed)
                    }
                    Button("Pair this iPhone") {
                        Task { await pairDesktop() }
                    }
                    .disabled(isWorking || !fingerprintConfirmed || sessionID.isEmpty || pairingCode.isEmpty)
                }
            }

            if isWorking {
                Section { ProgressView("Connecting securely…") }
            }
            if let statusMessage {
                Section { Label(statusMessage, systemImage: "checkmark.circle").foregroundStyle(.green) }
            }
            if let errorMessage {
                Section { Label(errorMessage, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
            }

            Section("Paired desktops on this iPhone") {
                if devices.isEmpty {
                    Text("No desktops paired yet.")
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(devices) { device in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(device.name).font(.headline)
                            Text(device.endpoint.absoluteString)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text("Permissions: " + device.scopes.joined(separator: ", "))
                                .font(.caption)
                            Button("Remove from this iPhone", role: .destructive) {
                                Task { await removeDevice(device) }
                            }
                            .font(.caption)
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
        }
        .sheet(isPresented: $isScanningQR) {
            QRCodeScannerView { scannedValue in
                isScanningQR = false
                applyScannedQR(scannedValue)
            }
            .ignoresSafeArea()
            .overlay(alignment: .topTrailing) {
                Button("Close") { isScanningQR = false }
                    .font(.headline)
                    .padding(18)
                    .foregroundStyle(.white)
            }
            .presentationDetents([.large])
        }
        .navigationTitle("Desktop pairing")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: endpointText) { _, newValue in
            identityCheckID = UUID()
            inspectedEndpoint = nil
            fingerprint = nil
            fingerprintConfirmed = false
            if newValue != qrEndpointText {
                qrFingerprint = nil
                qrEndpointText = ""
            }
        }
        .task { await refreshDevices() }
    }

    @MainActor
    private func applyScannedQR(_ value: String) {
        guard let url = URL(string: value) else {
            errorMessage = "The scanned code is not a valid Project Freedom desktop QR code."
            return
        }
        do {
            let payload = try DesktopPairingQRPayload(url: url)
            qrEndpointText = payload.endpoint.absoluteString
            qrFingerprint = payload.certificateSHA256
            endpointText = payload.endpoint.absoluteString
            sessionID = payload.sessionID
            pairingCode = payload.code
            fingerprint = nil
            fingerprintConfirmed = false
            inspectedEndpoint = nil
            statusMessage = "QR details loaded. Checking the desktop certificate pin…"
            Task { await inspectDesktop() }
        } catch {
            errorMessage = "This QR code is not a valid local Project Freedom pairing code: " + error.localizedDescription
        }
    }

    private var endpointURL: URL? {
        guard let url = URL(string: endpointText.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme?.lowercased() == "https", url.host != nil else { return nil }
        return url
    }

    @MainActor
    private func inspectDesktop() async {
        guard let checkedEndpoint = endpointURL else { return }
        let checkID = UUID()
        identityCheckID = checkID
        isWorking = true
        errorMessage = nil
        statusMessage = nil
        fingerprint = nil
        fingerprintConfirmed = false
        inspectedEndpoint = nil
        defer { isWorking = false }
        do {
            let result = try await client.inspectIdentity(endpoint: checkedEndpoint)
            guard identityCheckID == checkID, endpointURL == checkedEndpoint else { return }
            fingerprint = result
            inspectedEndpoint = checkedEndpoint
            if qrEndpointText == endpointText, let qrFingerprint {
                guard result == qrFingerprint else {
                    fingerprintConfirmed = false
                    errorMessage = "The live desktop certificate does not match the pin in the QR code. Do not pair; create a fresh QR code from the desktop."
                    return
                }
                fingerprintConfirmed = true
                statusMessage = "Desktop certificate pin verified against the scanned QR code."
            }
        } catch {
            guard identityCheckID == checkID, endpointURL == checkedEndpoint else { return }
            fingerprint = nil
            inspectedEndpoint = nil
            errorMessage = "Could not inspect the desktop identity: " + error.localizedDescription
        }
    }

    @MainActor
    private func pairDesktop() async {
        guard let endpointURL, let fingerprint, fingerprintConfirmed,
              inspectedEndpoint == endpointURL else { return }
        isWorking = true
        errorMessage = nil
        statusMessage = nil
        defer { isWorking = false }
        do {
            let device = try await client.pair(
                endpoint: endpointURL,
                confirmedFingerprint: fingerprint,
                sessionID: sessionID,
                code: pairingCode,
                deviceName: deviceName
            )
            statusMessage = "Securely paired with " + device.name + "."
            onDevicePaired?(device)
            pairingCode = ""
            sessionID = ""
            fingerprintConfirmed = false
            await refreshDevices()
        } catch {
            errorMessage = "Pairing did not complete: " + error.localizedDescription
        }
    }

    @MainActor
    private func refreshDevices() async {
        do { devices = try await store.list() }
        catch { errorMessage = "Could not read paired devices from Keychain." }
    }

    @MainActor
    private func removeDevice(_ device: PairedDesktopDevice) async {
        do {
            try await store.delete(id: device.id)
            await refreshDevices()
            statusMessage = "Removed " + device.name + " from this iPhone. The desktop-side credential must be revoked separately."
        } catch {
            errorMessage = "Could not remove this device from Keychain."
        }
    }
}
