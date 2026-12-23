# Project Freedom cloud agent (no Memoh subscription required)

The Worker includes a lightweight cloud agent powered by Cloudflare Workers AI. It is separate from the optional Memoh bridge and does not require a Memoh Cloud subscription.

## What it can do

- Answer questions using the Cloudflare-hosted `@cf/zai-org/glm-4.7-flash` model.
- Search the public web through DuckDuckGo and read public HTTPS text/HTML pages.
- Save private notes only when the user explicitly asks it to remember/save something.
- Create task drafts in the user's private approval queue only when explicitly requested. After approval, a Durable Object alarm can run text-only research and writing tasks in the background, even if the PWA is closed.
- Keep the most recent 40 chat messages and up to 100 notes in the user's isolated Durable Object. Account export includes these records; account data deletion removes them.

The runtime is read-only on the public web. Approved background tasks can search/read pages and generate text results, but cannot send email, purchase items, change accounts, post to third-party services, or operate arbitrary apps. Those capabilities require separate connectors and explicitly approved executors.

## Free-tier behavior

- Workers AI's Free plan allocation is **10,000 neurons per day**. When the allocation is exhausted, further requests fail until the daily reset; the Worker does not switch to a paid plan or create an overage charge.
- The selected GLM-4.7-Flash model supports function calling and is available on Workers Free.
- Cloudflare Workers Free request/CPU and Durable Object limits still apply. The agent rate-limits each signed-in user to 12 chat requests per minute.
- The agent uses direct HTTPS text fetches for search and page reading. It does not use Browser Run yet.

Check current official limits before relying on the service for heavy workloads:
- [Workers AI pricing and free allocation](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [GLM-4.7-Flash model and function-calling support](https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/)
- [Workers Free plan limits](https://developers.cloudflare.com/workers/platform/pricing/)

## Deployment requirements

1. Keep the Cloudflare account on Workers Free.
2. The Worker config includes the `[ai]` binding named `AI`; the manual deployment workflow bundles it.
3. Configure Firebase on the no-cost Spark plan, enable verified Email/Password sign-in, and set the Firebase project ID plus the verified email allowlist. See [the Firebase setup guide](FIREBASE-SETUP.md). Cloudflare Access is an alternative identity provider.
4. Set the exact app origin and Cloudflare API credentials before manually deploying. The Memoh HTTPS base URL and server-side encryption key are optional and only needed if you later enable the Memoh bridge.
5. Do not run the Worker deployment workflow until the account variables/secrets are configured and the user has separately authorized deployment.

## Data and safety

Chat history and saved notes are scoped to the verified Firebase user or Cloudflare Access identity. Webpage text is treated as untrusted input, and only read-only web tools are exposed. The model cannot bypass the Worker-side approval queue. Only approved task drafts are claimed by the background executor; failures are recorded and are not automatically retried in a loop.
