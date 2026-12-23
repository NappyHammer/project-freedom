# Project Freedom: free Firebase sign-in setup

This configures identity only. It does not deploy the Cloudflare Worker or connect Memoh.

## 1. Create a Firebase project without billing

1. Open https://console.firebase.google.com/ and create a project.
2. Keep the project on the **Spark (no-cost)** plan.
3. Do not add a billing account, payment card, or upgrade to Blaze.
4. In Project settings, add a **Web app** and copy its web configuration.

Firebase Authentication's ordinary email/password provider is available on Spark. Do not choose phone/SMS authentication.

## 2. Enable verified email/password sign-in

1. In Firebase Console, open **Authentication**.
2. Select **Get started**, then **Sign-in method**.
3. Enable **Email/Password** (not phone).
4. In Authentication settings, add `nappyhammer.github.io` to Authorized domains if it is not already present.
5. Leave email verification enabled. Project Freedom rejects unverified accounts from its server API.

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

The deployment workflow can now use Firebase identity instead of requiring a Cloudflare Access team or audience. It requires Cloudflare deployment credentials and the Firebase project ID/email allowlist. The app origin and workers.dev route are already pinned in the Worker configuration. You do not need to configure Memoh or create an encryption key to use the initial cloud agent. Those are optional if you later add the Memoh bridge.

## Cost and safety

- Keep Firebase on Spark. Do not link Cloud Billing or upgrade to Blaze.
- Email/password authentication is the intended free path; SMS/phone auth is excluded.
- Firebase tokens are verified by the Worker and each verified UID receives a separate Durable Object namespace.
- This setup does not make the Worker live. Backend deployment remains a separate, manual step. The deployment needs a Cloudflare API token and account ID, plus the Firebase settings above; no card, Memoh subscription, or encryption secret is required for the cloud-agent-only setup.
