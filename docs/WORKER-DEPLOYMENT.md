# Cloudflare Worker deployment setup (free plan)

This guide prepares the backend deployment without changing the Cloudflare billing plan. **Do not run the deployment workflow until the user separately authorizes it.**

## 1. Keep the account on Workers Free

Use the existing Cloudflare account and keep the Workers plan on Free. Do not add a payment card or upgrade to Workers Paid. The Worker uses SQLite-backed Durable Objects and the Workers AI binding.

## 2. Create the Worker placeholder

The first deployment creates a new Worker, which requires broader Workers permissions than updating an existing Worker. To keep the CI token narrow:

1. Open Cloudflare Dashboard → **Workers & Pages**.
2. Create a Worker named exactly `project-freedom-agent`.
3. Deploy the default starter Worker once.
4. Confirm the `workers.dev` route is enabled. The configured address is `https://project-freedom-agent.reaperexile30.workers.dev`.

This is only a placeholder. The Project Freedom code replaces it during the later authorized deployment. Do not create a custom domain.

## 3. Create a narrowly scoped API token

Cloudflare's current permissions documentation says an existing Worker can be deployed with the **Workers Editor** role scoped to that Worker. A brand-new Worker requires Workers Admin, which is why the placeholder step comes first.

1. Open **My Profile → API Tokens → Create Custom Token**.
2. Grant **Workers → Editor** scoped to the `project-freedom-agent` Worker if the UI offers per-Worker scope.
3. Do not grant account-wide Administrator, Zone/Routes, Pages, DNS, or unrelated product access.
4. Copy the token once. Never paste it into ChatGPT or the Project Freedom app.

If Cloudflare's token editor does not offer a per-Worker Editor scope, stop and check the current role options rather than granting broad Admin access automatically.

Official permissions reference: [Cloudflare Workers roles and permissions](https://developers.cloudflare.com/workers/authorization/).

## 4. Add GitHub Actions credentials

In the Project Freedom GitHub repository, open **Settings → Secrets and variables → Actions**.

Add these repository secrets:
- `CLOUDFLARE_API_TOKEN`: the scoped token created above.
- `CLOUDFLARE_ACCOUNT_ID`: the account ID shown in the Cloudflare dashboard.

Add these repository variables:
- `FIREBASE_PROJECT_ID`: the Firebase project ID.
- `FIREBASE_ALLOWED_EMAILS`: the verified email address you want to allow. Additional addresses can be comma-separated.

The app origin and Worker URL are already configured. No Memoh URL, encryption key, Access team, or payment method is needed for the initial cloud-agent setup.

## 5. Deployment remains a separate approval

The GitHub Actions workflow is manual. Once the Firebase project, allowlist, placeholder Worker, and scoped token are ready, the user must explicitly authorize running **Deploy background agent**. The workflow deploys the Worker, SQLite Durable Object migration, and Workers AI binding.

After deployment, verify `/health` and test sign-in/chat from the live PWA. Do not expose the Worker before Firebase allowlisting is configured.
