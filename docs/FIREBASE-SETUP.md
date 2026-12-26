# Project Freedom: free Firebase sign-in setup

This configures identity only. It does not deploy the Cloudflare Worker or connect Memoh.

## 1. Use the existing Firebase project or configure your own fork

The standard Project Freedom build is already configured for its existing Firebase project. Users of the published app do not need to create a project or paste configuration values.

If you are deploying your own fork, create or select a Firebase project in the Firebase Console, keep it on the **Spark (no-cost)** plan, do not add billing or upgrade to Blaze, and register a **Web app**. Update `firebase-config.js` and the native `ios/project.yml` build settings with that project's public client configuration. Keep the Worker `FIREBASE_PROJECT_ID` and allowlist variables aligned with the same project.

Firebase Authentication's email/password provider is available on Spark. Project Freedom's PWA currently uses email/password; the separate native iOS app uses Sign in with Apple. Do not choose phone/SMS authentication.

## 2. Enable the providers used by each client

1. In Firebase Console, open **Authentication → Sign-in method**.
2. Enable **Email/Password** for the existing PWA (not phone/SMS).
3. Enable **Apple** for the native iOS app.
4. In Authentication settings, add `nappyhammer.github.io` to Authorized domains if it is not already present.
5. Leave email verification enabled. The Worker requires a verified email claim for allowlisted accounts, regardless of the provider.

## 3. Configure the Project Freedom app

The public Firebase web-app configuration for the standard Project Freedom build is bundled into both the PWA and native iOS app. Open the app's **Settings** view; it connects to the configured Firebase project automatically. You do not need to copy or type the project ID, web API key, app ID, or auth domain. A self-hosted fork must update the two client configuration locations described above.

Create an account if you do not already have one, open the verification email, and verify it. Then sign in. The PWA keeps its Firebase session in browser-managed local persistence; the native app keeps its refresh token in the iOS Keychain.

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
6. The Firebase Web API key and project ID are already bundled in `ios/project.yml`; no manual Firebase key entry is required. Configure the deployed HTTPS Worker origin as `FREEDOM_API_BASE_URL` when building the native app.
7. Ensure the Firebase project ID matches the Worker variable `FIREBASE_PROJECT_ID`. Add the verified email claim issued for the Apple-linked Firebase account to `FIREBASE_ALLOWED_EMAILS`. If the user selects Apple's private email relay, allowlist that relay address.
8. Build and test on a physical iPhone. Simulator/CI success alone does not verify Apple provider configuration or the live Worker.

The Apple Developer account must have the capabilities needed to configure Sign in with Apple. No Apple private key, signing certificate, or Firebase service-account credential belongs in this repository.

## Cost and safety

- Keep Firebase on Spark. Do not link Cloud Billing or upgrade to Blaze.
- The PWA uses email/password and the native iOS app uses Apple; SMS/phone auth is excluded.
- Firebase tokens are verified by the Worker and each verified UID receives a separate Durable Object namespace.
- This setup does not make the Worker live. Backend deployment remains a separate, manual step. The deployment needs a Cloudflare API token and account ID, plus the Firebase settings above; no card, Memoh subscription, or encryption secret is required for the cloud-agent-only setup.
