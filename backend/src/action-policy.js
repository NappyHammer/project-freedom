/**
 * Fail-closed action policy primitives for the future durable Memoh adapter.
 *
 * This module is deliberately not wired to a live tool executor yet. It defines
 * the contract that an executor must call immediately before every side effect.
 */
const CONSEQUENTIAL_TOOLS = new Set([
  "email.send",
  "message.send",
  "file.write",
  "file.delete",
  "purchase.create",
  "payment.submit",
  "account.settings.update",
  "content.publish"
]);

const READ_ONLY_TOOLS = new Set([
  "web.search",
  "web.open",
  "file.list",
  "file.read",
  "email.search",
  "email.read"
]);

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isJsonValue(value, seen = new Set(), depth = 0) {
  if (depth > 20) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || seen.has(value)) return false;
  if (!Array.isArray(value) && !isPlainObject(value)) return false;
  seen.add(value);
  const valid = Array.isArray(value)
    ? Object.keys(value).length === value.length &&
      Array.from({ length: value.length }, (_, index) =>
        Object.prototype.hasOwnProperty.call(value, index) && isJsonValue(value[index], seen, depth + 1)
      ).every(Boolean)
    : Object.keys(value).every(key =>
        !["__proto__", "prototype", "constructor"].includes(key) &&
        value[key] !== undefined && isJsonValue(value[key], seen, depth + 1)
      );
  seen.delete(value);
  return valid;
}

function isCanonicalUtcTimestamp(value) {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(key => JSON.stringify(key) + ":" + canonicalize(value[key])).join(",") + "}";
}

export function validateActionProposal(action) {
  if (!isPlainObject(action)) return { ok: false, error: "Action must be an object." };
  const allowedFields = new Set(["id", "userId", "tool", "target", "parameters", "scopes", "risk", "expiresAt"]);
  if (Object.keys(action).some(key => !allowedFields.has(key))) {
    return { ok: false, error: "Action contains unsupported fields." };
  }
  if (typeof action.id !== "string" || !action.id || action.id.length > 128) {
    return { ok: false, error: "Action ID is invalid." };
  }
  if (typeof action.userId !== "string" || !action.userId || action.userId.length > 256) {
    return { ok: false, error: "Action owner is invalid." };
  }
  if (typeof action.tool !== "string" || !/^[a-z][a-z0-9_.-]{1,100}$/.test(action.tool)) {
    return { ok: false, error: "Tool name is invalid." };
  }
  if (typeof action.target !== "string" || !action.target || action.target.length > 2048 ||
      /[\u0000-\u001f\u007f]/.test(action.target)) {
    return { ok: false, error: "Action target is invalid." };
  }
  if (!isPlainObject(action.parameters) || !isJsonValue(action.parameters)) return { ok: false, error: "Action parameters must be a JSON object containing only finite JSON values." };
  if (!Array.isArray(action.scopes) || action.scopes.length < 1 || action.scopes.length > 32 ||
      action.scopes.some(scope => typeof scope !== "string" || !scope || scope.length > 128) ||
      new Set(action.scopes).size !== action.scopes.length ||
      action.scopes.some(scope => scope !== action.tool && !scope.startsWith(action.tool + ":"))) {
    return { ok: false, error: "Action scopes are invalid or do not match the requested tool." };
  }
  if (!isCanonicalUtcTimestamp(action.expiresAt)) {
    return { ok: false, error: "Action expiry must be a canonical UTC ISO timestamp." };
  }
  if (action.risk !== "read_only" && action.risk !== "consequential") {
    return { ok: false, error: "Action risk classification is invalid." };
  }
  if (READ_ONLY_TOOLS.has(action.tool) && action.risk !== "read_only") {
    return { ok: false, error: "Read-only tool has an incompatible risk classification." };
  }
  if (CONSEQUENTIAL_TOOLS.has(action.tool) && action.risk !== "consequential") {
    return { ok: false, error: "Consequential tool requires consequential classification." };
  }
  if (!READ_ONLY_TOOLS.has(action.tool) && !CONSEQUENTIAL_TOOLS.has(action.tool)) {
    return { ok: false, error: "Tool is not on the approved tool allowlist." };
  }
  try {
    const encoded = canonicalize(action);
    if (encoded.length > 32_000) return { ok: false, error: "Action proposal is too large." };
  } catch {
    return { ok: false, error: "Action proposal is not safely serializable." };
  }
  return { ok: true };
}

export async function actionApprovalDigest(action) {
  const validation = validateActionProposal(action);
  if (!validation.ok) throw new TypeError(validation.error);
  const bytes = new TextEncoder().encode(canonicalize(action));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Verify exact approval immediately before execution. The caller must persist
 * and atomically consume approval.usedAt in the same transaction as claiming
 * the action; this pure check alone does not prevent replay.
 */
export async function checkActionExecution({ action, approval, now = Date.now(), grantedScopes = [] }) {
  const validation = validateActionProposal(action);
  if (!validation.ok) return { allowed: false, reason: validation.error };
  if (!Number.isFinite(now)) return { allowed: false, reason: "Execution clock is invalid." };
  if (!approval || typeof approval !== "object") return { allowed: false, reason: "Approval is required." };
  if (approval.userId !== action.userId) return { allowed: false, reason: "Approval owner does not match action owner." };
  if (approval.actionId !== action.id) return { allowed: false, reason: "Approval is for a different action." };
  if (approval.usedAt) return { allowed: false, reason: "Approval has already been used." };
  if (!isCanonicalUtcTimestamp(approval.expiresAt) || Date.parse(approval.expiresAt) <= now) {
    return { allowed: false, reason: "Approval expiry is invalid or expired." };
  }
  if (Date.parse(action.expiresAt) <= now) return { allowed: false, reason: "Action has expired." };
  if (!Array.isArray(grantedScopes) || action.scopes.some(scope => !grantedScopes.includes(scope))) {
    return { allowed: false, reason: "Required tool scope has not been granted." };
  }
  if (action.risk === "consequential" && approval.explicitConfirmation !== true) {
    return { allowed: false, reason: "Explicit confirmation is required for consequential actions." };
  }
  const expectedDigest = await actionApprovalDigest(action);
  if (approval.actionDigest !== expectedDigest) {
    return { allowed: false, reason: "Action parameters changed after approval." };
  }
  return { allowed: true, reason: "Exact action approval is valid." };
}
