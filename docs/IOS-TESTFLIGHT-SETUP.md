# iPhone TestFlight setup

Project Freedom's iPhone app is built on GitHub-hosted macOS runners. You do not need a Mac or PC locally. Physical-device installation still requires Apple signing and an Apple Developer Program membership.

## Distribution path

The `.github/workflows/ios-testflight.yml` workflow uses Xcode's Apple-managed cloud signing. It does not require a locally exported P12 certificate or provisioning profile. It is manual-only and defaults to producing a signed IPA artifact; uploading to TestFlight is a separate, explicit workflow input.

The workflow can only be manually dispatched after the workflow file is present on the repository's default branch. This PR is still a draft and is intentionally not merged or published.

## Apple account prerequisites

1. Enroll in the Apple Developer Program and accept the current agreements.
2. In the Apple Developer account, register the explicit App ID `com.projectfreedom.ios` and enable the Sign in with Apple capability used by the app.
3. In App Store Connect, create the Project Freedom app record using the same bundle ID.
4. Create an App Store Connect API key with a role that permits the required signing and TestFlight operations (Admin is the simplest role for initial setup). Download its private `.p8` key once and store it securely.

Apple's Xcode command-line tools support App Store Connect API-key authentication for automatic signing on CI machines. Xcode can create and update the app ID, certificates, and provisioning profiles when automatic signing and `-allowProvisioningUpdates` are enabled.

## GitHub Actions secrets

Add these repository secrets under **Settings → Secrets and variables → Actions**:

| Secret | Value |
| --- | --- |
| `APPLE_TEAM_ID` | Your Apple Developer Team ID (not your Apple Account email). |
| `APP_STORE_CONNECT_KEY_ID` | The API key's Key ID. |
| `APP_STORE_CONNECT_ISSUER_ID` | The API key's Issuer ID. |
| `APP_STORE_CONNECT_PRIVATE_KEY` | The complete contents of the downloaded `AuthKey_….p8` file, including its BEGIN/END lines. |

Never put the private key in the repository, an issue, a pull-request comment, or this chat. Do not send credentials to anyone. If a key is exposed, revoke it in App Store Connect and create a replacement.

## First signing run

After the workflow is available on the default branch and the secrets are configured:

1. Open the repository's **Actions** tab.
2. Select **iOS TestFlight distribution**.
3. Choose **Run workflow** with `upload_to_testflight = false` first.
4. Review the signed IPA artifact and the workflow logs. This first run verifies cloud signing and packaging without uploading a beta build.
5. Only after the archive/export succeeds and the app record is correct, run it again with `upload_to_testflight = true` to submit the build to App Store Connect.

A TestFlight upload is an external publication action. Keep that input false unless you explicitly intend to submit a build. Apple must process the uploaded build before it appears for testing. Then add the intended tester in App Store Connect and install Apple's TestFlight app on the iPhone to accept the invitation and install Project Freedom.

## Current boundary

The existing CI success is an unsigned simulator build, not a signed device package. No signing credentials have been configured, no signed IPA has been produced, and nothing has been uploaded to Apple. The app must still pass physical-iPhone acceptance tests before it can be considered complete.
