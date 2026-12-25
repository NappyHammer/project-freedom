import { checkActionExecution } from "./action-policy.js";

const READ_ONLY_ADAPTERS = new Set(["web.search", "web.open"]);
const MAX_OUTPUT_CHARACTERS = 12_000;

function validateAdapterInput(action) {
  if (action.risk !== "read_only" || !READ_ONLY_ADAPTERS.has(action.tool)) {
    throw new Error("No executor is available for this action. Only approved read-only web actions are supported.");
  }
  if (action.tool === "web.search") {
    const query = action.parameters?.query;
    if (Object.keys(action.parameters || {}).some(key => key !== "query") ||
        typeof query !== "string" || query.trim().length < 3 ||
        query.length > 200 || query !== action.target) {
      throw new Error("Web search parameters must exactly match the approved target.");
    }
    return { query };
  }
  const url = action.parameters?.url;
  if (Object.keys(action.parameters || {}).some(key => key !== "url") ||
      typeof url !== "string" || url !== action.target || url.length > 2048) {
    throw new Error("Web open URL must exactly match the approved target.");
  }
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("Web open requires a valid public HTTPS URL."); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password ||
      parsed.port && parsed.port !== "443" || parsed.hostname === "localhost" ||
      parsed.hostname.endsWith(".localhost") || parsed.hostname.endsWith(".local") ||
      parsed.hostname.endsWith(".internal") || parsed.hostname.endsWith(".test") ||
      parsed.hostname.includes(":") || parsed.hostname === "0.0.0.0" ||
      /^[0-9]{1,3}(?:\.[0-9]{1,3}){3}$/.test(parsed.hostname)) {
    throw new Error("Web open requires a public HTTPS URL.");
  }
  return { url: parsed.href };
}

/**
 * Execute only a digest-approved read-only web action through injected adapters.
 * The Durable Object must atomically consume the approval and issue the lease
 * before calling this function. This function never claims or consumes approval.
 */
export async function executeApprovedReadOnlyAction({
  action, approval, grantedScopes = [], adapters = {}, now = Date.now()
}) {
  const checked = await checkActionExecution({ action, approval, grantedScopes, now });
  if (!checked.allowed) throw new Error(checked.reason);

  const input = validateAdapterInput(action);
  const adapter = action.tool === "web.search" ? adapters.search : adapters.open;
  if (typeof adapter !== "function") {
    throw new Error("The approved read-only provider adapter is not configured.");
  }

  const result = await adapter(input);
  let output;
  try { output = JSON.stringify(result); }
  catch { throw new Error("The provider returned a non-serializable result."); }
  if (typeof output !== "string" || output.length > MAX_OUTPUT_CHARACTERS) {
    throw new Error("The provider result exceeds the action output limit.");
  }
  return output;
}
