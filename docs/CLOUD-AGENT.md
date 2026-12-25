# Project Freedom cloud agent (no Memoh subscription required)

The Worker includes a lightweight cloud agent powered by Cloudflare Workers AI. It is separate from the optional Memoh bridge and does not require a Memoh Cloud subscription.

## What it can do

- Answer questions using the Cloudflare-hosted `@cf/zai-org/glm-4.7-flash` model.
- Generate images from text prompts using Cloudflare-hosted `@cf/black-forest-labs/flux-1-schnell`. The endpoint requires verified per-user authentication and limits each user to five images per ten minutes. Image requests consume the same 10,000-neuron daily free allocation as cloud chat; no paid fallback is configured.
- Search multiple independent public-web providers concurrently (Tavily keyless, DuckDuckGo, Bing, Hacker News Algolia, Google News RSS, and GDELT), combine readable results, deduplicate URLs, and return source links. News/discussion indexes are supplemental, not general search replacements.
- Explicit search commands (for example, “search the whole web for …”) bypass model inference and run even when the free AI inference allowance is exhausted. Provider availability, rate limits, indexing, and provider-side filtering still apply.
- Read public HTTPS text/HTML/JSON/XML pages with size limits and redirects disabled.
- Save private notes only when the user explicitly asks it to remember/save something.
- Create task drafts in the user's private approval queue only when explicitly requested. After approval, a Durable Object alarm runs text-only research and writing tasks in the background, even if the PWA is closed. The task runner can use the cloud model's read-only web tools; it cannot perform third-party write actions.
- Keep the most recent 40 chat messages and up to 100 notes in the user's isolated Durable Object. Account export includes these records; account data deletion removes them.

The runtime is read-only on the public web. Approved background tasks can search/read pages and generate text results, but cannot send email, purchase items, change accounts, post to third-party services, or operate arbitrary apps. Typed action proposals have approval and validation storage, but no external action executor is connected.

## Free-tier behavior

- Workers AI's Free plan allocation is **10,000 neurons per day**. When the allocation is exhausted, further requests fail until the daily reset; the Worker does not switch to a paid plan or create an overage charge.
- The selected GLM-4.7-Flash model supports function calling and is available on Workers Free.
- Cloudflare Workers Free request/CPU and Durable Object limits still apply. The agent rate-limits each signed-in user to 12 chat requests per minute.
- The Worker uses direct HTTPS fetches for search and page reading. It does not use a full browser automation runtime yet. Search providers may block, rate-limit, or omit results; the app cannot guarantee access to every indexed page or bypass provider controls.

Check current official limits before relying on the service for heavy workloads:
- [Workers AI pricing and free allocation](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [GLM-4.7-Flash model and function-calling support](https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/)
- [Workers Free plan limits](https://developers.cloudflare.com/workers/platform/pricing/)

## Deployment requirements

1. Keep the Cloudflare account on Workers Free.
2. The Worker config includes the `[ai]` binding named `AI`; the manual deployment workflow bundles it.
3. Configure Firebase on the no-cost Spark plan, enable verified Email/Password sign-in, and set the Firebase project ID plus the verified email allowlist. See [the Firebase setup guide](FIREBASE-SETUP.md). Cloudflare Access is an alternative identity provider.
4. Keep the exact app origin and Cloudflare API credentials configured. The GitHub Actions Worker deployment workflow is manual-only: dispatch it after a release review; merges to `main` do not publish backend changes. It validates the selected Firebase/Access configuration and smoke-tests `/health` after deployment. Do not add paid services or change the Cloudflare billing plan.

## Data and safety

Chat history and saved notes are scoped to the verified Firebase user or Cloudflare Access identity. Webpage text is treated as untrusted input, and only read-only web tools are exposed. The model cannot bypass the Worker-side approval queue. Only approved task drafts are claimed by the background executor; failures are recorded and are not automatically retried in a loop.
