# Project Freedom: free Firebase sign-in setup

This configures identity only. It does not deploy the Cloudflare Worker or connect Memoh.

## 1. Create a Firebase project without billing

1. Open https://console.firebase.google.com/ and create a project.
2. Keep the project on the **Spark (no-cost)** plan.
3. Do not add a billing account, payment card, or upgrade to Blaze.
4. In Project settings, add a **Web app** and copy its web configuration.

Firebase Authentication's email/password provider is available on Spark. Project Freedom's PWA currently uses email/password; the separate native iOS app uses Sign in with Apple. Do not choose phone/SMS authentication.

## 2. Enable the providers used by each client

1. In Firebase Console, open **Authentication → Sign-in method**.
2. Enable **Email/Password** for the existing PWA (not phone/SMS).
3. Enable **Apple** for the native iOS app.
4. In Authentication settings, add `nappyhammer.github.io` to Authorized domains if it is not already present.
5. Leave email verification enabled. The Worker requires a verified email claim for allowlisted accounts, regardless of the provider.

## 3. Configure the Project Freedom app

Open the live app in Safari and go to **Approvals**. In **Secure account sign-in**, enter these values from the Firebase web-app config:

- **Firebase project ID**: `projectId`
- **Firebase web API key**: `apiKey`
- **Firebase web app ID**: `appId`
- **Firebase auth domain**: `authDomain`

Tap **Save Firebase settings**, create an account, open the verification email, and verify it. Return to the app and sign in.

The web API key is public client configuration, not a service-account secret. Never paste a Firebase service-account private key into the app, GitHub, or chat.

## 4. Configure the Worker deployment variable

In GitHub, open the Project Freedom repository's **Settings → Secrets and variables → Actions → Variables** and add:

- `FIREBASE_PROJECT_ID`: the exact same project ID from Firebase.
- `FIREBASE_ALLOWED_EMAILS`: the verified email address for the account you created in the app. Add additional allowed addresses as a comma-separated list.

The deployment workflow can now use Firebase identity instead of requiring a Cloudflare Access team or audience. It requires Cloudflare deployment credentials, the exact app origin, and the Firebase project ID/email allowlist. You do not need to configure Memoh or create an encryption key to use the initial cloud agent. Those are optional if you later add the Memoh bridge.

## Native iOS app: Sign in with Apple

The native SwiftUI app uses **Sign in with Apple** through Firebase Authentication. This is the native app's sign-in path; the existing PWA continues to use email/password.

1. Join the Apple Developer Program. Sign in with Apple cannot be configured for an app without the required Apple Developer membership.
2. In **Certificates, Identifiers & Profiles**, enable the **Sign in with Apple** capability for the app identifier `com.projectfreedom.ios`.
3. Associate the website with the app as required by Apple's Sign in with Apple configuration. Create a **Services ID** and register this Firebase return URL, replacing the placeholder with the exact project ID:
   `https://FIREBASE_PROJECT_ID.firebaseapp.com/__/auth/handler`
4. Create a **Sign in with Apple** private key. Record the Apple **Team ID**, **Key ID**, and **Services ID**; keep the downloaded private key private and out of GitHub.
5. In Firebase Console → **Authentication → Sign-in method → Apple**, enable Apple and enter the Services ID, Team ID, Key ID, and private key as requested by Firebase. Follow Firebase's current console validation if it asks for additional Apple configuration.
6. The repository's XcodeGen project specification already bundles the public Firebase web-app API key and the HTTPS Worker origin as client configuration. Do not replace these with service-account credentials or private keys.
7. Ensure the Firebase project ID matches the Worker variable `FIREBASE_PROJECT_ID`. Add the verified email claim issued for the Apple-linked Firebase account to `FIREBASE_ALLOWED_EMAILS`. If the user selects Apple's private email relay, allowlist that relay address.
8. Build and test on a physical iPhone. Simulator/CI success alone does not verify Apple provider configuration or the live Worker.

The Apple Developer account must have the capabilities needed to configure Sign in with Apple. No Apple private key, signing certificate, or Firebase service-account credential belongs in this repository.

## Cost and safety

- Keep Firebase on Spark. Do not link Cloud Billing or upgrade to Blaze.
- The PWA uses email/password and the native iOS app uses Apple; SMS/phone auth is excluded.
- Firebase tokens are verified by the Worker and each verified UID receives a separate Durable Object namespace.
- This setup does not make the Worker live. Backend deployment remains a separate, manual step. The deployment needs a Cloudflare API token and account ID, plus the Firebase settings above; no card, Memoh subscription, or encryption secret is required for the cloud-agent-only setup.
