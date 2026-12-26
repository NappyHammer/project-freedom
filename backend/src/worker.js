import { verifyCloudflareAccessJwt } from "./access-auth.js";
import { verifyFreedomRunnerToken } from "./github-actions-auth.js";
import { verifyFirebaseIdToken } from "./firebase-auth.js";
import { runAgentTurn, generateAgentImage, webSearch, openUrl } from "./agent-runtime.js";
import { decryptSecret, encryptSecret } from "./secret-vault.js";
import { actionApprovalDigest, checkActionExecution, validateActionProposal } from "./action-policy.js";
import { executeApprovedReadOnlyAction } from "./read-only-action-adapters.js";

/**
 * Project Freedom background-agent foundation.
 * Durable per-user task/action state, approval checks, audit events, and scheduled
 * heartbeat. Approved read-only web search/page-reading actions use a narrow
 * executor; consequential third-party side effects remain disabled until separately
 * configured adapters and their approval/lease contracts are independently validated.
 */
const MAX_AUTOMATIC_TASK_RETRIES = 2;
const TASK_LEASE_MS = 5 * 60 * 1000;
const TASK_RETRY_BASE_MS = 30 * 1000;
const TASK_RETRY_MAX_MS = 5 * 60 * 1000;

function taskRetryDelay(retryNumber) {
  return Math.min(TASK_RETRY_BASE_MS * (2 ** Math.max(0, retryNumber - 1)), TASK_RETRY_MAX_MS);
}

function nextTaskAlarmAt(tasks, now = Date.now()) {
  const deadlines = [];
  for (const task of tasks) {
    if (task.status === "approved_waiting_for_executor") {
      if (task.retryAt) {
        const retryAt = Date.parse(task.retryAt);
        if (Number.isFinite(retryAt)) deadlines.push(Math.max(now + 1000, retryAt));
      } else if (!task.lastError) deadlines.push(now + 1000);
    } else if (task.status === "running") {
      const leaseExpiry = Date.parse(task.leaseExpiresAt || "");
      if (Number.isFinite(leaseExpiry)) deadlines.push(Math.max(now + 1000, leaseExpiry));
    }
  }
  return deadlines.length ? Math.min(...deadlines) : null;
}

async function scheduleBackgroundAlarm(storage, now = Date.now()) {
  const tasks = (await storage.get("tasks")) || [];
  const actions = (await storage.get("actions")) || [];
  const taskAlarm = nextTaskAlarmAt(tasks, now);
  const actionAlarm = actions.some(action => action.status === "approved_waiting_for_executor")
    ? now + 1000
    : null;
  const deadlines = [taskAlarm, actionAlarm].filter(value => Number.isFinite(value));
  if (deadlines.length) await storage.setAlarm(Math.min(...deadlines));
  else await storage.deleteAlarm();
}

async function sha256Text(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// Bind approval to the exact immutable task payload. The executor re-checks
// this digest immediately before issuing a lease; a changed task fails closed.
async function taskApprovalDigest(task) {
  const canonical = JSON.stringify({ id: task.id, title: task.title, details: task.details || "" });
  const bytes = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function publicTask(task) {
  const { leaseToken, approvedPayloadDigest, ...visible } = task;
  return visible;
}

function publicAction(record) {
  const { leaseToken, proposal, ...state } = record;
  const { userId, ...visibleProposal } = proposal || {};
  return { ...visibleProposal, ...state };
}


async function consumeRateLimit(storage, key, limit, windowMs, now = Date.now()) {
  const attempts = ((await storage.get(key)) || [])
    .filter(timestamp => Number.isFinite(timestamp) && now - timestamp < windowMs);
  if (attempts.length >= limit) return false;
  attempts.push(now);
  await storage.put(key, attempts);
  return true;
}

async function appendAuditEvent(storage, fields) {
  const { entityType, entityId, event, status, now = Date.now() } = fields;
  const cutoff = now - 90 * 24 * 60 * 60 * 1000;
  const events = ((await storage.get("auditEvents")) || [])
    .filter(item => Number.isFinite(Date.parse(item.timestamp)) && Date.parse(item.timestamp) >= cutoff);
  const record = {
    id: crypto.randomUUID(), entityType, entityId, event, status,
    timestamp: new Date(now).toISOString()
  };
  for (const key of ["attempt", "automaticRetries", "retryAt", "resultSha256", "resultLength", "terminal"]) {
    if (fields[key] !== undefined) record[key] = fields[key];
  }
  events.unshift(record);
  await storage.put("auditEvents", events.slice(0, 2000));
}

async function invalidateTaskApproval(storage, tasks, task, now, reason) {
  task.status = "awaiting_approval";
  task.approvedAt = null;
  task.lastError = reason;
  delete task.approvedPayloadDigest;
  delete task.leaseToken;
  delete task.leaseExpiresAt;
  delete task.retryAt;
  task.automaticRetries = 0;
  await storage.put("tasks", tasks);
  await appendAuditEvent(storage, {
    entityType: "task",
    entityId: task.id,
    event: "approval_invalidated",
    status: task.status,
    now,
    attempt: task.attempts || 0,
    automaticRetries: 0,
    terminal: true
  });
}

function publicAuditEvent(event) {
  const visible = {
    id: event.id, entityType: event.entityType, entityId: event.entityId,
    event: event.event, status: event.status, timestamp: event.timestamp
  };
  for (const key of ["attempt", "automaticRetries", "retryAt", "resultSha256", "resultLength", "terminal"]) {
    if (event[key] !== undefined) visible[key] = event[key];
  }
  return visible;
}

export class FreedomState {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/audit" && request.method === "GET") {
      return json({ events: ((await this.state.storage.get("auditEvents")) || []).slice(0, 100).map(publicAuditEvent) });
    }
    // Internal-only audit append route; the public Worker exposes GET only.
    if (url.pathname === "/audit" && request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Audit event must be valid JSON." }, 400); }
      const allowed = new Set([
        "memoh.connected", "memoh.disconnected", "memoh.chat_connected",
        "memoh.tool_approval_requested", "memoh.tool_approved", "memoh.tool_rejected",
        "session.created", "agent.turn", "agent.note_saved",
        "connector.updated", "connector.disconnected", "connector.reauth_requested",
        "code_patch.created"
      ]);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          !allowed.has(body.event) ||
          typeof body.entityId !== "string" || !body.entityId || body.entityId.length > 256) {
        return json({ error: "Audit event is invalid." }, 400);
      }
      const [entityType, eventName] = body.event.split(".");
      await this.state.storage.transaction(async storage => {
        await appendAuditEvent(storage, {
          entityType, entityId: body.entityId, event: eventName,
          status: typeof body.status === "string" ? body.status.slice(0, 64) : "recorded"
        });
      });
      return json({ ok: true });
    }
    const conversationDeleteMatch = url.pathname.match(/^\/agent\/conversations\/([A-Za-z0-9_-]{1,64})$/);
    if (conversationDeleteMatch && request.method === "DELETE") {
      const conversationId = conversationDeleteMatch[1];
      const conversations = (await this.state.storage.get("agentConversations")) || [];
      const legacyMessages = (await this.state.storage.get("agentMessages")) || [];
      const exists = conversations.some(item => item.id === conversationId) ||
        (conversationId === "default" && legacyMessages.length > 0);
      if (!exists) return json({ error: "Conversation not found." }, 404);
      await this.state.storage.delete("agentConversation:" + conversationId);
      await this.state.storage.put("agentConversations", conversations.filter(item => item.id !== conversationId));
      if (conversationId === "default") await this.state.storage.delete("agentMessages");
      return json({ ok: true, conversationId });
    }
    if (url.pathname === "/agent/conversations" && request.method === "GET") {
      const conversations = (await this.state.storage.get("agentConversations")) || [];
      const legacyMessages = (await this.state.storage.get("agentMessages")) || [];
      const hasLegacy = legacyMessages.length > 0 && !conversations.some(item => item.id === "default");
      const items = hasLegacy
        ? [{ id: "default", title: "Previous conversation", createdAt: null,
            updatedAt: legacyMessages.at(-1)?.createdAt || null, messageCount: legacyMessages.length }, ...conversations]
        : conversations;
      return json({ conversations: items.slice(0, 50).sort((a, b) =>
        String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""))) });
    }
    if (url.pathname === "/agent/history" && request.method === "GET") {
      const conversationId = url.searchParams.get("conversationId") || "default";
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(conversationId)) {
        return json({ error: "Conversation ID is invalid." }, 400);
      }
      const stored = await this.state.storage.get("agentConversation:" + conversationId);
      const legacy = conversationId === "default" ? (await this.state.storage.get("agentMessages")) || [] : [];
      return json({ messages: (stored || legacy).slice(-40) });
    }
    if (url.pathname === "/agent/history" && request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Agent history must be valid JSON." }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          !Array.isArray(body.messages) || body.messages.length > 40 ||
          Object.keys(body).some(key => !["messages", "conversationId"].includes(key)) ||
          (body.conversationId !== undefined &&
            (typeof body.conversationId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.conversationId))) ||
          body.messages.some(item => !item || typeof item !== "object" ||
            !["user", "assistant"].includes(item.role) ||
            typeof item.content !== "string" || item.content.length > 12_000)) {
        return json({ error: "Agent history is invalid." }, 400);
      }
      const conversationId = body.conversationId || "default";
      const now = new Date().toISOString();
      const current = (await this.state.storage.get("agentConversations")) || [];
      const existing = current.find(item => item.id === conversationId);
      const legacyMessages = (await this.state.storage.get("agentMessages")) || [];
      const hasUnlistedLegacyDefault = legacyMessages.length > 0 && !current.some(item => item.id === "default");
      const effectiveConversationCount = current.length + (hasUnlistedLegacyDefault ? 1 : 0);
      if (!existing && !(conversationId === "default" && hasUnlistedLegacyDefault) &&
          effectiveConversationCount >= 50) {
        return json({ error: "Conversation limit reached. Delete an old conversation before creating another." }, 409);
      }
      const firstUserMessage = body.messages.find(item => item.role === "user")?.content || "";
      const generatedTitle = firstUserMessage.trim().slice(0, 64);
      const title = existing?.title && existing.title !== "New chat"
        ? existing.title
        : (generatedTitle || existing?.title || "New chat");
      const metadata = {
        id: conversationId,
        title,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        messageCount: body.messages.length
      };
      const conversations = [metadata, ...current.filter(item => item.id !== conversationId)];
      await this.state.storage.put("agentConversation:" + conversationId, body.messages);
      await this.state.storage.put("agentConversations", conversations);
      if (conversationId === "default") await this.state.storage.put("agentMessages", body.messages);
      return json({ ok: true, count: body.messages.length, conversation: metadata });
    }
    if (url.pathname === "/agent/rate-limit" && request.method === "POST") {
      const allowed = await this.state.storage.transaction(async storage =>
        consumeRateLimit(storage, "agentChatTimes", 12, 60_000));
      return allowed ? json({ allowed: true }) : json({ error: "Cloud agent rate limit reached. Wait one minute and try again." }, 429);
    }
    if (url.pathname === "/agent/image-rate-limit" && request.method === "POST") {
      const allowed = await this.state.storage.transaction(async storage =>
        consumeRateLimit(storage, "agentImageTimes", 5, 10 * 60_000));
      return allowed ? json({ allowed: true }) : json({ error: "Image generation is limited to five images every ten minutes. Please wait before trying again." }, 429);
    }
    if (url.pathname === "/agent/notes" && request.method === "GET") {
      return json({ notes: ((await this.state.storage.get("agentNotes")) || []).slice(0, 100) });
    }
    if (url.pathname === "/agent/notes" && request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Memory note must be valid JSON." }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.note !== "string" || !body.note.trim() || body.note.length > 500 ||
          Object.keys(body).some(key => key !== "note")) {
        return json({ error: "Memory note must contain one non-empty note up to 500 characters." }, 400);
      }
      const notes = await this.state.storage.transaction(async storage => {
        const current = (await storage.get("agentNotes")) || [];
        const entry = { id: crypto.randomUUID(), note: body.note.trim(), createdAt: new Date().toISOString() };
        current.unshift(entry);
        await storage.put("agentNotes", current.slice(0, 100));
        await appendAuditEvent(storage, { entityType: "agent", entityId: entry.id, event: "note_saved", status: "saved" });
        return entry;
      });
      return json({ ok: true, note: notes }, 201);
    }
    const codePatchStatusMatch = url.pathname.match(/^\/code-patches\/([0-9a-f-]{36})\/status$/i);
    if (codePatchStatusMatch && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid status payload." }, 400); }
      if (!["queued_for_validation", "validating", "pull_request_opened", "validation_failed"].includes(body?.status) ||
          typeof body.message !== "string" || body.message.length > 300 ||
          (body.pullRequestUrl !== undefined && (typeof body.pullRequestUrl !== "string" ||
            !/^https:\/\/github\.com\/NappyHammer\/project-freedom\/pull\/\d+$/.test(body.pullRequestUrl))) ||
          (body.workflowRunUrl !== undefined && (typeof body.workflowRunUrl !== "string" ||
            !/^https:\/\/github\.com\/NappyHammer\/project-freedom\/actions\/runs\/\d+$/.test(body.workflowRunUrl))) ) {
        return json({ error: "Invalid code candidate status." }, 400);
      }
      const items = (await this.state.storage.get("codePatches")) || [];
      const index = items.findIndex(item => item.id === codePatchStatusMatch[1]);
      if (index < 0) return json({ error: "Code candidate not found." }, 404);
      items[index] = { ...items[index], status: body.status, statusMessage: body.message,
        ...(body.pullRequestUrl ? { pullRequestUrl: body.pullRequestUrl } : {}),
        ...(body.workflowRunUrl ? { workflowRunUrl: body.workflowRunUrl } : {}),
        updatedAt: new Date().toISOString() };
      await this.state.storage.put("codePatches", items);
      await appendAuditEvent(this.state.storage, { entityType: "code_patch", entityId: codePatchStatusMatch[1], event: body.status, status: body.status });
      return json({ ok: true });
    }
    if (url.pathname === "/automation/oidc/consume" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid token identifier." }, 400); }
      if (typeof body?.jti !== "string" || !body.jti || body.jti.length > 256 ||
          !Number.isFinite(body.expiresAt) || body.expiresAt <= Date.now() || body.expiresAt > Date.now() + 15 * 60 * 1000) {
        return json({ error: "Invalid or expired token identifier." }, 400);
      }
      const accepted = await this.state.storage.transaction(async storage => {
        const now = Date.now();
        const used = ((await storage.get("usedRunnerOidcJtis")) || []).filter(item => item.expiresAt > now);
        if (used.some(item => item.jti === body.jti)) return false;
        used.push({ jti: body.jti, expiresAt: body.expiresAt });
        await storage.put("usedRunnerOidcJtis", used.slice(-1000));
        return true;
      });
      return accepted ? json({ ok: true }) : json({ error: "Token already consumed." }, 409);
    }
    if (url.pathname === "/automation/code-patches/enqueue" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid queue candidate." }, 400); }
      const pathAllowed = path => ["app.js", "index.html", "styles.css", "model-worker.js", "README.md"].includes(path) ||
        path.startsWith("docs/") || path.startsWith("tests/") || /^backend\/src\/[^/]+\.test\.js$/.test(path);
      const headers = typeof body?.patch === "string" ? [...body.patch.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)] : [];
      const paths = headers.map(match => match[2]);
      const sections = typeof body?.patch === "string" ? body.patch.split(/^diff --git /m).slice(1) : [];
      const sectionMarkersMatch = sections.length === headers.length && sections.every((section, index) => {
        const lines = section.split("\n");
        const hunkIndex = lines.findIndex(line => line.startsWith("@@"));
        const metadata = lines.slice(0, hunkIndex < 0 ? lines.length : hunkIndex);
        const oldLine = metadata.find(line => line.startsWith("--- "));
        const newLine = metadata.find(line => line.startsWith("+++ "));
        const oldName = oldLine?.slice(4).split("\t")[0];
        const newName = newLine?.slice(4).split("\t")[0];
        const path = paths[index];
        return (oldName === "a/" + path || oldName === "/dev/null") && newName === "b/" + path;
      });
      const validPaths = paths.length > 0 && paths.length <= 12 && sectionMarkersMatch &&
        headers.every(match => match[1] === match[2] && pathAllowed(match[2]) &&
          /^[A-Za-z0-9._/-]+$/.test(match[2]) && !match[2].split("/").some(part => !part || part === "." || part === "..") &&
          !/(?:auth|secret|credential|worker|wrangler|package\.json|safety|policy)/i.test(match[2])) &&
        Array.isArray(body.paths) && body.paths.length === paths.length &&
        new Set(body.paths).size === paths.length && body.paths.every(path => paths.includes(path));
      if (!body || !/^user-[a-f0-9]{64}$/.test(body.ownerNamespace || "") ||
          typeof body.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id) ||
          typeof body.title !== "string" || !body.title.trim() || body.title.length > 100 || /[\r\n\u0000-\u001f\u007f]/.test(body.title) ||
          typeof body.summary !== "string" || !body.summary.trim() || body.summary.length > 500 ||
          typeof body.patch !== "string" || !body.patch.trim() || new TextEncoder().encode(body.patch).length > 50000 ||
          !validPaths || new Set(paths).size !== paths.length ||
          /^(?:old|new) mode |^deleted file mode |^GIT binary patch|^new file mode 120000|^old file mode 120000|^rename (?:from|to) /m.test(body.patch)) {
        return json({ error: "Candidate failed the independent queue validation." }, 400);
      }
      const result = await this.state.storage.transaction(async storage => {
        const now = Date.now();
        const rateKey = "codePatchRate:" + body.ownerNamespace;
        const attempts = ((await storage.get(rateKey)) || []).filter(value => now - value < 60 * 60 * 1000);
        if (attempts.length >= 3) return { error: "Code candidate submission limit reached; try again later.", status: 429 };
        const queue = (await storage.get("automationCodePatches")) || [];
        if (queue.some(item => item.id === body.id)) return { error: "Candidate already queued.", status: 409 };
        attempts.push(now);
        await storage.put(rateKey, attempts);
        const candidate = { id: body.id, ownerNamespace: body.ownerNamespace, title: body.title.trim(),
          summary: body.summary.trim(), patch: body.patch, paths, status: "queued_for_validation",
          createdAt: new Date(now).toISOString(), leaseToken: null, leaseExpiresAt: 0 };
        const retained = queue.filter(item => item.status === "queued_for_validation" ||
          item.status === "validating" || now - Date.parse(item.createdAt) < 30 * 24 * 60 * 60 * 1000);
        if (retained.filter(item => ["queued_for_validation", "validating"].includes(item.status)).length >= 50) {
          return { error: "The isolated validation queue is full; try again later.", status: 429 };
        }
        retained.unshift(candidate);
        await storage.put("automationCodePatches", retained.slice(0, 100));
        return { candidate: { id: candidate.id, status: candidate.status } };
      });
      return result.error ? json({ error: result.error }, result.status) : json({ ok: true, candidate: result.candidate }, 201);
    }
    if (url.pathname === "/automation/code-patches/claim" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid claim payload." }, 400); }
      const claim = await this.state.storage.transaction(async storage => {
        const now = Date.now();
        const runnerRunId = typeof body?.runnerRunId === "string" ? body.runnerRunId : "";
        if (!runnerRunId || runnerRunId.length > 64) return null;
        const queue = (await storage.get("automationCodePatches")) || [];
        const candidate = queue.find(item => item.status === "queued_for_validation" ||
          (item.status === "validating" && item.leaseExpiresAt <= now));
        if (!candidate) return null;
        candidate.status = "validating";
        candidate.leaseToken = crypto.randomUUID();
        candidate.leaseExpiresAt = now + 30 * 60 * 1000;
        candidate.leaseRunId = runnerRunId;
        candidate.attempts = (candidate.attempts || 0) + 1;
        await storage.put("automationCodePatches", queue);
        return { ...candidate };
      });
      return claim ? json({ candidate: claim }) : json({ candidate: null });
    }
    if (url.pathname === "/automation/code-patches/complete" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid completion payload." }, 400); }
      const result = await this.state.storage.transaction(async storage => {
        const queue = (await storage.get("automationCodePatches")) || [];
        const candidate = queue.find(item => item.id === body?.id);
        if (!candidate || candidate.status !== "validating" || !candidate.leaseToken ||
            candidate.leaseToken !== body.leaseToken || candidate.leaseExpiresAt < Date.now() ||
            candidate.leaseRunId !== body.runnerRunId) {
          return { error: "Candidate lease is invalid or expired.", status: 409 };
        }
        if (!["pull_request_opened", "validation_failed"].includes(body.status) ||
            typeof body.message !== "string" || body.message.length > 300 ||
            (body.pullRequestUrl !== undefined && (typeof body.pullRequestUrl !== "string" ||
              !/^https:\/\/github\.com\/NappyHammer\/project-freedom\/pull\/\d+$/.test(body.pullRequestUrl))) ||
          (body.workflowRunUrl !== undefined && (typeof body.workflowRunUrl !== "string" ||
              !/^https:\/\/github\.com\/NappyHammer\/project-freedom\/actions\/runs\/\d+$/.test(body.workflowRunUrl))) ) {
          return { error: "Invalid candidate completion.", status: 400 };
        }
        candidate.status = body.status;
        candidate.statusMessage = body.message;
        if (body.pullRequestUrl) candidate.pullRequestUrl = body.pullRequestUrl;
        if (body.workflowRunUrl) candidate.workflowRunUrl = body.workflowRunUrl;
        candidate.completedAt = new Date().toISOString();
        candidate.leaseToken = null;
        candidate.leaseExpiresAt = 0;
        candidate.leaseRunId = "";
        await storage.put("automationCodePatches", queue);
        return { ownerNamespace: candidate.ownerNamespace, id: candidate.id, status: candidate.status,
          message: candidate.statusMessage, pullRequestUrl: candidate.pullRequestUrl || null,
          workflowRunUrl: candidate.workflowRunUrl || null };
      });
      return result.error ? json({ error: result.error }, result.status) : json(result);
    }
    if (url.pathname === "/code-patches" && request.method === "GET") {
      return json({ codePatches: ((await this.state.storage.get("codePatches")) || []).slice(0, 20) });
    }
    if (url.pathname === "/code-patches" && request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Code candidate must be valid JSON." }, 400); }
      const allowedCodePath = path => ["app.js", "index.html", "styles.css", "model-worker.js", "README.md"].includes(path) ||
        path.startsWith("docs/") || path.startsWith("tests/") || /^backend\/src\/[^/]+\.test\.js$/.test(path);
      const pathsOk = Array.isArray(body?.paths) && body.paths.length > 0 && body.paths.length <= 12 &&
        body.paths.every(path => typeof path === "string" && path.length <= 180 &&
          /^[A-Za-z0-9._/-]+$/.test(path) && !path.split("/").some(part => !part || part === "." || part === "..") && allowedCodePath(path));
      const diffPaths = typeof body?.patch === "string"
        ? [...body.patch.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)].map(match => match[2])
        : [];
      const diffMatchesPaths = diffPaths.length > 0 &&
        diffPaths.length === new Set(body?.paths || []).size &&
        diffPaths.every(path => body.paths.includes(path));
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.title !== "string" || !body.title.trim() || body.title.length > 100 ||
          typeof body.summary !== "string" || !body.summary.trim() || body.summary.length > 500 ||
          typeof body.patch !== "string" || !body.patch.trim() || new TextEncoder().encode(body.patch).length > 50000 ||
          !pathsOk || !diffMatchesPaths || Object.keys(body).some(key => !["title", "summary", "patch", "paths"].includes(key))) {
        return json({ error: "Code candidate is invalid or exceeds its limits." }, 400);
      }
      const candidate = {
        id: crypto.randomUUID(), title: body.title.trim(), summary: body.summary.trim(),
        patch: body.patch, paths: [...new Set(body.paths)], status: "awaiting_validation",
        createdAt: new Date().toISOString(), baseRef: "main"
      };
      await this.state.storage.transaction(async storage => {
        const current = (await storage.get("codePatches")) || [];
        current.unshift(candidate);
        await storage.put("codePatches", current.slice(0, 20));
        await appendAuditEvent(storage, { entityType: "code_patch", entityId: candidate.id, event: "created", status: "awaiting_validation" });
      });
      return json({ ok: true, candidate: { ...candidate, patch: undefined } }, 201);
    }
    if (url.pathname === "/improvements" && request.method === "GET") {
      return json({ improvements: ((await this.state.storage.get("improvementProposals")) || []).slice(0, 50) });
    }
    if (url.pathname === "/improvements" && request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Capability proposal must be valid JSON." }, 400); }
      const listOk = (value, maxItems, maxLength) => Array.isArray(value) && value.length > 0 &&
        value.length <= maxItems && value.every(item => typeof item === "string" && item.trim() && item.length <= maxLength);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.title !== "string" || !body.title.trim() || body.title.length > 120 ||
          typeof body.objective !== "string" || !body.objective.trim() || body.objective.length > 1200 ||
          !listOk(body.capabilityGaps, 6, 240) ||
          !listOk(body.implementationSteps, 8, 400) ||
          !listOk(body.verification, 8, 300) ||
          !["low", "medium", "high", "critical"].includes(body.riskLevel) ||
          typeof body.approvalRequired !== "boolean" ||
          Object.keys(body).some(key => !["title", "objective", "capabilityGaps", "implementationSteps", "verification", "riskLevel", "approvalRequired"].includes(key))) {
        return json({ error: "Capability proposal is invalid or exceeds its limits." }, 400);
      }
      const sensitive = /auth|credential|secret|permission|privacy|safety|billing|payment|production|external action|account access|approval/i;
      const combined = [body.title, body.objective, ...body.capabilityGaps, ...body.implementationSteps].join(" ");
      const approvalRequired = body.approvalRequired || body.riskLevel !== "low" || sensitive.test(combined);
      const proposal = {
        id: crypto.randomUUID(), ...body,
        riskLevel: approvalRequired && body.riskLevel === "low" ? "high" : body.riskLevel,
        approvalRequired, status: "proposed", createdAt: new Date().toISOString()
      };
      const proposals = await this.state.storage.transaction(async storage => {
        const current = (await storage.get("improvementProposals")) || [];
        current.unshift(proposal);
        await storage.put("improvementProposals", current.slice(0, 50));
        await appendAuditEvent(storage, { entityType: "improvement", entityId: proposal.id, event: "proposal_created", status: "review_required" });
        return current.slice(0, 50);
      });
      return json({ ok: true, proposal, count: proposals.length }, 201);
    }
    if (url.pathname === "/account/export" && request.method === "GET") {
      const tasks = (await this.state.storage.get("tasks")) || [];
      const actions = (await this.state.storage.get("actions")) || [];
      const auditEvents = (await this.state.storage.get("auditEvents")) || [];
      const agentMessages = (await this.state.storage.get("agentMessages")) || [];
      const storedConversations = (await this.state.storage.get("agentConversations")) || [];
      const agentConversations = await Promise.all(storedConversations.map(async conversation => ({
        ...conversation,
        messages: ((await this.state.storage.get("agentConversation:" + conversation.id)) ||
          (conversation.id === "default" ? agentMessages : [])).slice(-40)
      })));
      if (agentMessages.length && !agentConversations.some(item => item.id === "default")) {
        agentConversations.push({
          id: "default", title: "Previous conversation", createdAt: null,
          updatedAt: agentMessages.at(-1)?.createdAt || null,
          messageCount: agentMessages.length, messages: agentMessages.slice(-40)
        });
      }
      const agentNotes = (await this.state.storage.get("agentNotes")) || [];
      const improvementProposals = (await this.state.storage.get("improvementProposals")) || [];
      const codePatches = (await this.state.storage.get("codePatches")) || [];
      const credential = (await this.state.storage.get("memohCredential")) || null;
      return json({
        exportedAt: new Date().toISOString(),
        tasks: tasks.slice(0, 200).map(publicTask),
        actions: actions.slice(0, 200).map(publicAction),
        auditEvents: auditEvents.slice(0, 2000).map(publicAuditEvent),
        agentMessages: agentMessages.slice(-40),
        agentConversations: agentConversations.slice(0, 50),
        agentNotes: agentNotes.slice(0, 100),
        improvementProposals: improvementProposals.slice(0, 50),
        codePatches: codePatches.slice(0, 20).map(({ patch, ...candidate }) => candidate),
        memoh: { connected: Boolean(credential), connectedAt: credential?.connectedAt || null }
      });
    }
    if (url.pathname === "/account/data" && request.method === "DELETE") {
      await this.state.storage.deleteAll();
      return json({ ok: true, deleted: true });
    }
    if (url.pathname === "/memoh/login-attempt" && request.method === "POST") {
      const now = Date.now();
      const attempts = await this.state.storage.transaction(async storage => {
        const recent = ((await storage.get("memohLoginAttempts")) || [])
          .filter(timestamp => Number.isFinite(timestamp) && now - timestamp < 15 * 60 * 1000);
        if (recent.length >= 5) return { limited: true, count: recent.length };
        recent.push(now);
        await storage.put("memohLoginAttempts", recent);
        return { limited: false, count: recent.length };
      });
      return json(attempts, attempts.limited ? 429 : 200);
    }
    // Internal Durable Object credential slot. The Worker bridge stores only
    // an AES-GCM envelope here; provider passwords and plaintext tokens never
    // enter Durable Object storage.
    if (url.pathname === "/memoh/credential" && request.method === "GET") {
      return json({ credential: (await this.state.storage.get("memohCredential")) || null });
    }
    if (url.pathname === "/memoh/credential" && request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "Credential envelope must be valid JSON." }, 400); }
      if (!body || typeof body !== "object" ||
          typeof body.connectedAt !== "string" || !body.envelope ||
          body.envelope.version !== 1 || body.envelope.algorithm !== "A256GCM" ||
          typeof body.envelope.iv !== "string" || typeof body.envelope.ciphertext !== "string") {
        return json({ error: "Credential envelope is invalid." }, 400);
      }
      await this.state.storage.put("memohCredential", {
        connectedAt: body.connectedAt,
        sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
        expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
        envelope: body.envelope
      });
      return json({ ok: true, stored: true });
    }
    if (url.pathname === "/memoh/credential" && request.method === "DELETE") {
      await this.state.storage.delete("memohCredential");
      return json({ ok: true, deleted: true });
    }
    if (url.pathname === "/memoh/ws-ticket/issue" && request.method === "POST") {
      const now = Date.now();
      const allowed = await this.state.storage.transaction(async storage => {
        const recent = ((await storage.get("memohWsTicketIssueTimes")) || [])
          .filter(timestamp => Number.isFinite(timestamp) && now - timestamp < 60_000);
        if (recent.length >= 30) return false;
        recent.push(now);
        await storage.put("memohWsTicketIssueTimes", recent);
        return true;
      });
      return allowed ? json({ ok: true }) : json({ error: "Too many WebSocket tickets. Wait before reconnecting." }, 429);
    }
    if (url.pathname === "/memoh/ws-ticket/consume" && request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch { return json({ error: "WebSocket ticket request is invalid." }, 400); }
      if (!body || typeof body.nonce !== "string" ||
          !/^[0-9a-f-]{36}$/i.test(body.nonce) ||
          !Number.isFinite(body.expiresAt)) {
        return json({ error: "WebSocket ticket request is invalid." }, 400);
      }
      const consumed = await this.state.storage.transaction(async storage => {
        const now = Date.now();
        const used = ((await storage.get("usedMemohWsTickets")) || [])
          .filter(item => item.expiresAt > now);
        if (used.some(item => item.nonce === body.nonce)) return false;
        if (body.expiresAt <= now || body.expiresAt > now + 30_000) return false;
        used.push({ nonce: body.nonce, expiresAt: body.expiresAt });
        await storage.put("usedMemohWsTickets", used.slice(-200));
        return true;
      });
      return consumed ? json({ ok: true }) : json({ error: "WebSocket ticket is expired or already used." }, 401);
    }
    if (url.pathname === "/actions" && request.method === "GET") {
      return json({ actions: ((await this.state.storage.get("actions")) || []).map(publicAction) });
    }
    if (url.pathname === "/actions" && request.method === "POST") {
      let action;
      try { action = await request.json(); }
      catch { return json({ error: "Action proposal must be valid JSON." }, 400); }
      const validation = validateActionProposal(action);
      if (!validation.ok) return json({ error: validation.error }, 400);
      const now = Date.now();
      const expiresAt = Date.parse(action.expiresAt);
      if (expiresAt <= now || expiresAt > now + 24 * 60 * 60 * 1000) {
        return json({ error: "Action expiry must be within the next 24 hours." }, 400);
      }
      const result = await this.state.storage.transaction(async storage => {
        const actions = (await storage.get("actions")) || [];
        if (actions.length >= 200) return { error: "Action queue is full.", status: 409 };
        if (actions.some(item => item.id === action.id)) return { error: "Action ID already exists.", status: 409 };
        if (!await consumeRateLimit(storage, "actionCreateTimes", 20, 60_000, now)) {
          return { error: "Action proposal limit reached. Try again in one minute.", status: 429 };
        }
        const stored = {
          id: action.id,
          proposal: action,
          status: "awaiting_approval",
          createdAt: new Date(now).toISOString(),
          approvedAt: null,
          completedAt: null
        };
        actions.unshift(stored);
        await storage.put("actions", actions);
        await appendAuditEvent(storage, {
          entityType: "action", entityId: action.id, event: "proposed",
          status: stored.status, now
        });
        return { action: stored };
      });
      if (result.error) return json({ error: result.error }, result.status || 409);
      return json({ action: publicAction(result.action) }, 201);
    }
    const actionMatch = url.pathname.match(/^\/actions\/([\w-]+)\/(approve|claim|complete|fail|cancel)$/);
    if (actionMatch && request.method === "POST") {
      const actionId = actionMatch[1];
      const operation = actionMatch[2];
      let body = {};
      if (["approve", "complete", "fail"].includes(operation)) {
        try { body = await request.json(); }
        catch { return json({ error: "Action request must be valid JSON." }, 400); }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return json({ error: "Action request must be a JSON object." }, 400);
        }
      }
      const result = await this.state.storage.transaction(async storage => {
        const actions = (await storage.get("actions")) || [];
        const action = actions.find(item => item.id === actionId);
        if (!action) return { status: 404, error: "Action not found." };
        const now = Date.now();
        if (operation === "approve") {
          if (Object.keys(body).some(key => key !== "explicitConfirmation") ||
              typeof body.explicitConfirmation !== "boolean") {
            return { status: 400, error: "Approval must include only an explicitConfirmation boolean." };
          }
          if (action.status !== "awaiting_approval") return { status: 409, error: "Action is not awaiting approval." };
          if (action.proposal.risk === "consequential" && body.explicitConfirmation !== true) {
            return { status: 409, error: "Explicit confirmation is required for consequential actions." };
          }
          if (Date.parse(action.proposal.expiresAt) <= now) return { status: 409, error: "Action has expired." };
          const digest = await actionApprovalDigest(action.proposal);
          const approvalsValue = await storage.get("actionApprovals");
          const approvals = approvalsValue instanceof Map ? approvalsValue : new Map(Object.entries(approvalsValue || {}));
          approvals.set(actionId, {
            actionId,
            userId: action.proposal.userId,
            actionDigest: digest,
            expiresAt: new Date(Math.min(Date.parse(action.proposal.expiresAt), now + 15 * 60 * 1000)).toISOString(),
            explicitConfirmation: body.explicitConfirmation,
            grantedScopes: action.proposal.scopes,
            usedAt: null
          });
          action.status = "approved_waiting_for_executor";
          action.approvedAt = new Date(now).toISOString();
          await storage.put("actionApprovals", approvals);
        } else if (operation === "claim") {
          if (action.status !== "approved_waiting_for_executor") {
            return { status: 409, error: "Action is not approved and available for execution." };
          }
          const approvalsValue = await storage.get("actionApprovals");
          const approvals = approvalsValue instanceof Map ? approvalsValue : new Map(Object.entries(approvalsValue || {}));
          const approval = approvals.get(actionId);
          const checked = await checkActionExecution({
            action: action.proposal,
            approval,
            now,
            grantedScopes: approval?.grantedScopes || []
          });
          if (!checked.allowed) return { status: 409, error: checked.reason };
          // Consume approval and create the lease in one Durable Object transaction.
          approval.usedAt = new Date(now).toISOString();
          action.status = "executing";
          action.leaseToken = crypto.randomUUID();
          action.leaseExpiresAt = new Date(now + 5 * 60 * 1000).toISOString();
          await storage.put("actionApprovals", approvals);
          await storage.put("actions", actions);
          await appendAuditEvent(storage, {
            entityType: "action", entityId: action.id, event: "claimed",
            status: action.status, now
          });
          return { status: 200, action, leaseToken: action.leaseToken };
        } else if (operation === "cancel") {
          if (!["awaiting_approval", "approved_waiting_for_executor"].includes(action.status)) {
            return { status: 409, error: "Action can no longer be cancelled." };
          }
          action.status = "cancelled";
          action.cancelledAt = new Date(now).toISOString();
          const approvalsValue = await storage.get("actionApprovals");
          const approvals = approvalsValue instanceof Map ? approvalsValue : new Map(Object.entries(approvalsValue || {}));
          const approval = approvals.get(actionId);
          if (approval && !approval.usedAt) {
            approval.usedAt = new Date(now).toISOString();
            approval.revokedAt = new Date(now).toISOString();
            await storage.put("actionApprovals", approvals);
          }
        } else {
          if (typeof body.leaseToken !== "string" || action.status !== "executing" ||
              body.leaseToken !== action.leaseToken ||
              Date.parse(action.leaseExpiresAt || "") <= now) {
            return { status: 409, error: "Action execution lease is invalid or expired." };
          }
          if (operation === "complete") {
            if (Object.keys(body).some(key => !["leaseToken", "output"].includes(key)) ||
                typeof body.output !== "string" || body.output.length > 12_000) {
              return { status: 400, error: "Completion requires a leaseToken and output up to 12,000 characters." };
            }
            action.status = "completed";
            action.output = body.output;
            action.completedAt = new Date(now).toISOString();
          } else {
            if (Object.keys(body).some(key => !["leaseToken", "error"].includes(key)) ||
                typeof body.error !== "string" || body.error.length > 1000) {
              return { status: 400, error: "Failure requires a leaseToken and error up to 1,000 characters." };
            }
            action.status = "failed";
            action.lastError = body.error;
          }
          delete action.leaseToken;
          delete action.leaseExpiresAt;
        }
        await storage.put("actions", actions);
        await appendAuditEvent(storage, {
          entityType: "action",
          entityId: action.id,
          event: operation === "approve" ? "approved" :
            operation === "complete" ? "completed" :
            operation === "fail" ? "failed" : operation,
          status: action.status,
          now
        });
        return { status: 200, action };
      });
      if (result.error) return json({ error: result.error }, result.status);
      if (operation === "approve") await this.state.storage.setAlarm(Date.now() + 1000);
      return json({
        action: publicAction(result.action),
        ...(result.leaseToken ? { leaseToken: result.leaseToken } : {})
      }, result.status || 200);
    }
    if (url.pathname === "/heartbeat" && request.method === "POST") {
      const heartbeat = { lastHeartbeat: new Date().toISOString(), runtime: "cloudflare-workers" };
      await this.state.storage.put("heartbeat", heartbeat);
      return json({ ok: true, ...heartbeat });
    }
    if (url.pathname === "/heartbeat" && request.method === "GET") {
      return json((await this.state.storage.get("heartbeat")) || { lastHeartbeat: null });
    }
    if (url.pathname === "/tasks" && request.method === "GET") {
      return json({ tasks: ((await this.state.storage.get("tasks")) || []).map(publicTask) });
    }
    if (url.pathname === "/tasks" && request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Request body must contain valid JSON." }, 400);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json({ error: "Request body must be a JSON object." }, 400);
      }
      if (typeof body.title !== "string" || !body.title.trim()) {
        return json({ error: "A non-empty task title is required." }, 400);
      }
      if (body.title.trim().length > 200) {
        return json({ error: "Task title must be 200 characters or fewer." }, 400);
      }
      if (body.details !== undefined && typeof body.details !== "string") {
        return json({ error: "Task details must be a string." }, 400);
      }
      if (typeof body.details === "string" && body.details.length > 5000) {
        return json({ error: "Task details must be 5,000 characters or fewer." }, 400);
      }
      const title = body.title.trim();
      const idempotencyKey = request.headers.get("idempotency-key");
      // Validate client-controlled replay keys before using them as storage keys.
      if (idempotencyKey !== null && !/^[\x21-\x7E]{1,128}$/.test(idempotencyKey)) {
        return json({ error: "Idempotency-Key must contain 1 to 128 printable ASCII characters without spaces." }, 400);
      }
      const create = async storage => {
        const now = Date.now();
        const tasks = (await storage.get("tasks")) || [];
        const storedRecords = await storage.get("idempotency");
        const records = storedRecords instanceof Map
          ? storedRecords
          : new Map(Object.entries(storedRecords || {}));
        // Retain replay records for 24 hours, with a hard cap against unbounded storage.
        for (const [key, record] of records) {
          if (!record || now - record.createdAt > 86_400_000) records.delete(key);
        }
        const fingerprint = JSON.stringify({ title, details: body.details || "" });
        if (idempotencyKey && records.has(idempotencyKey)) {
          const previous = records.get(idempotencyKey);
          if (previous.fingerprint !== fingerprint) return { conflict: true };
          return { task: previous.task, replay: true };
        }
        if (!await consumeRateLimit(storage, "taskCreateTimes", 20, 60_000, now)) {
          return { rateLimited: true };
        }
        const task = {
          id: crypto.randomUUID(),
          title,
          details: body.details || "",
          status: "awaiting_approval",
          createdAt: new Date(now).toISOString(),
          approvedAt: null,
          completedAt: null,
          attempts: 0,
          automaticRetries: 0
        };
        tasks.unshift(task);
        await storage.put("tasks", tasks.slice(0, 200));
        await appendAuditEvent(storage, {
          entityType: "task", entityId: task.id, event: "created",
          status: task.status, now
        });
        if (idempotencyKey) {
          records.set(idempotencyKey, { task, createdAt: now, fingerprint });
          if (records.size > 500) {
            const oldest = [...records.entries()]
              .sort((a, b) => a[1].createdAt - b[1].createdAt);
            for (const [key] of oldest.slice(0, records.size - 500)) records.delete(key);
          }
          await storage.put("idempotency", records);
        }
        return { task, replay: false };
      };
      // A Durable Object transaction prevents two simultaneous retries from
      // creating duplicate tasks with the same key.
      const result = await this.state.storage.transaction(create);
      if (result.conflict) return json({ error: "Idempotency-Key was already used for a different task payload." }, 409);
      if (result.rateLimited) return json({ error: "Task creation limit reached. Try again in one minute." }, 429);
      return json({ task: result.task, idempotentReplay: result.replay }, result.replay ? 200 : 201);
    }
    const match = url.pathname.match(/^\/tasks\/([\w-]+)\/(approve|cancel|claim|renew|complete|fail|retry)$/);
    if (match && request.method === "POST") {
      const action = match[2];
      let body = {};
      if (["renew", "complete", "fail"].includes(action)) {
        try { body = await request.json(); }
        catch { return json({ error: "Request body must contain valid JSON." }, 400); }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return json({ error: "Request body must be a JSON object." }, 400);
        }
      }
      if (action === "renew" && typeof body.leaseToken !== "string") {
        return json({ error: "A valid leaseToken is required." }, 400);
      }
      if (action === "complete" &&
          (typeof body.leaseToken !== "string" || typeof body.output !== "string" || body.output.length > 12000)) {
        return json({ error: "A valid leaseToken and output (up to 12,000 characters) are required." }, 400);
      }
      if (action === "fail" &&
          (typeof body.leaseToken !== "string" || typeof body.error !== "string" || body.error.length > 1000)) {
        return json({ error: "A valid leaseToken and error (up to 1,000 characters) are required." }, 400);
      }
      // State transitions and lease checks are serialized by the Durable Object.
      const result = await this.state.storage.transaction(async storage => {
        const tasks = (await storage.get("tasks")) || [];
        const task = tasks.find(item => item.id === match[1]);
        if (!task) return { status: 404, error: "Task not found." };
        const now = Date.now();
        if (action === "approve") {
          if (task.status !== "awaiting_approval") return { status: 409, error: "Task is not awaiting approval." };
          task.approvedPayloadDigest = await taskApprovalDigest(task);
          task.approvedAt = new Date(now).toISOString();
          task.status = "approved_waiting_for_executor";
          task.automaticRetries = 0;
          delete task.lastError;
          delete task.retryAt;
          delete task.failedAt;
        } else if (action === "retry") {
          if (!["approved_waiting_for_executor", "failed"].includes(task.status) ||
              typeof task.lastError !== "string" || !task.lastError) {
            return { status: 409, error: "Only a failed, previously approved task can be retried." };
          }
          const currentApprovalDigest = await taskApprovalDigest(task);
          if (!task.approvedPayloadDigest || task.approvedPayloadDigest !== currentApprovalDigest) {
            return { status: 409, error: "The task changed after approval. Create and approve a new task instead." };
          }
          delete task.lastError;
          delete task.retryAt;
          delete task.failedAt;
          task.automaticRetries = 0;
          task.retryRequestedAt = new Date(now).toISOString();
          task.status = "approved_waiting_for_executor";
        } else if (action === "cancel") {
          if (["completed", "cancelled"].includes(task.status)) return { status: 409, error: "Task is already closed." };
          task.status = "cancelled";
          delete task.leaseToken;
          delete task.leaseExpiresAt;
        } else if (action === "claim") {
          const leaseExpired = task.status === "running" && Date.parse(task.leaseExpiresAt || "") <= now;
          if (task.status !== "approved_waiting_for_executor" && !leaseExpired) {
            return { status: 409, error: "Task is not approved and available to run." };
          }
          if (task.status === "approved_waiting_for_executor" && task.retryAt &&
              Date.parse(task.retryAt) > now) {
            return { status: 409, error: "The next automatic retry is not due yet." };
          }
          // Legacy approvals without a payload digest are intentionally not
          // executable: ask the user to approve again under the bound policy.
          const currentApprovalDigest = await taskApprovalDigest(task);
          if (!task.approvedPayloadDigest || task.approvedPayloadDigest !== currentApprovalDigest) {
            const reason = "Approval no longer matches this task. Review and approve it again.";
            await invalidateTaskApproval(storage, tasks, task, now, reason);
            return { status: 409, error: reason };
          }
          const automaticRetries = Number.isInteger(task.automaticRetries) ? task.automaticRetries : 0;
          if (leaseExpired && automaticRetries >= MAX_AUTOMATIC_TASK_RETRIES) {
            task.status = "failed";
            task.failedAt = new Date(now).toISOString();
            task.lastError = "The execution lease expired after the automatic recovery limit.";
            delete task.leaseToken;
            delete task.leaseExpiresAt;
            await storage.put("tasks", tasks);
            await appendAuditEvent(storage, {
              entityType: "task", entityId: task.id, event: "failed",
              status: task.status, now, attempt: task.attempts || 0,
              automaticRetries, terminal: true
            });
            return { status: 409, error: "The task exceeded its automatic recovery limit." };
          }
          if (leaseExpired) task.automaticRetries = automaticRetries + 1;
          task.status = "running";
          task.leaseToken = crypto.randomUUID();
          task.leaseExpiresAt = new Date(now + TASK_LEASE_MS).toISOString();
          task.attempts = (task.attempts || 0) + 1;
          delete task.lastError;
          delete task.retryAt;
          task.startedAt = new Date(now).toISOString();
          await storage.put("tasks", tasks);
          await appendAuditEvent(storage, {
            entityType: "task", entityId: task.id, event: "claimed",
            status: task.status, now, attempt: task.attempts,
            automaticRetries: task.automaticRetries || 0
          });
          return { status: 200, task: publicTask(task), leaseToken: task.leaseToken };
        } else if (action === "renew") {
          if (task.status !== "running" || task.leaseToken !== body.leaseToken) {
            return { status: 409, error: "Execution lease is invalid or expired." };
          }
          if (Date.parse(task.leaseExpiresAt || "") <= now) {
            return { status: 409, error: "Execution lease has expired." };
          }
          const previousExpiry = Date.parse(task.leaseExpiresAt || "");
          task.leaseExpiresAt = new Date(Math.max(now + TASK_LEASE_MS, previousExpiry + 1)).toISOString();
          await storage.put("tasks", tasks);
          return { status: 200, task: publicTask(task), leaseToken: task.leaseToken };
        } else {
          if (task.status !== "running" || task.leaseToken !== body.leaseToken) {
            return { status: 409, error: "Execution lease is invalid or expired." };
          }
          if (Date.parse(task.leaseExpiresAt || "") <= now) {
            return { status: 409, error: "Execution lease has expired." };
          }
          if (action === "complete") {
            task.outputSha256 = await sha256Text(body.output);
            task.outputLength = body.output.length;
            task.status = "completed";
            task.output = body.output;
            task.completedAt = new Date(now).toISOString();
            delete task.lastError;
            delete task.retryAt;
          } else {
            task.lastError = body.error;
            const automaticRetries = Number.isInteger(task.automaticRetries) ? task.automaticRetries : 0;
            if (automaticRetries < MAX_AUTOMATIC_TASK_RETRIES) {
              task.automaticRetries = automaticRetries + 1;
              task.retryAt = new Date(now + taskRetryDelay(task.automaticRetries)).toISOString();
              task.status = "approved_waiting_for_executor";
            } else {
              task.status = "failed";
              task.failedAt = new Date(now).toISOString();
              delete task.retryAt;
            }
          }
          delete task.leaseToken;
          delete task.leaseExpiresAt;
        }
        await storage.put("tasks", tasks);
        if (["approve", "cancel", "complete", "fail", "retry"].includes(action)) {
          await appendAuditEvent(storage, {
            entityType: "task",
            entityId: task.id,
            event: action === "approve" ? "approved" :
              action === "complete" ? "completed" :
              action === "fail" ? "failed" :
              action === "cancel" ? "cancelled" :
              action === "retry" ? "retry_requested" : action,
            status: task.status,
            now,
            attempt: task.attempts,
            automaticRetries: task.automaticRetries,
            retryAt: task.retryAt,
            resultSha256: task.outputSha256,
            resultLength: task.outputLength,
            terminal: action === "fail" && task.status === "failed"
          });
        }
        return { status: 200, task };
      });
      if (result.error) {
        await scheduleBackgroundAlarm(this.state.storage);
        return json({ error: result.error }, result.status);
      }
      await scheduleBackgroundAlarm(this.state.storage);
      return json({ task: publicTask(result.task), ...(result.leaseToken ? { leaseToken: result.leaseToken } : {}) });
    }
    return json({ error: "Not found." }, 404);
  }

  async alarm() {
    await this.state.storage.deleteAlarm();
    const tasks = (await this.state.storage.get("tasks")) || [];
    const now = Date.now();
    // Recover expired leases and run only due retries. Keep concurrency small
    // so free-tier inference quotas and per-user isolation remain predictable.
    const candidates = tasks
      .filter(task =>
        (task.status === "approved_waiting_for_executor" &&
          (task.retryAt ? Date.parse(task.retryAt) <= now : !task.lastError)) ||
        (task.status === "running" && Date.parse(task.leaseExpiresAt || "") <= now)
      )
      .slice(0, 2);
    const claimed = [];
    for (const task of candidates) {
      const response = await this.fetch(new Request("https://state/tasks/" + task.id + "/claim", { method: "POST" }));
      if (response.ok) claimed.push(await response.json());
    }

    await Promise.all(claimed.map(async claim => {
      const leaseToken = claim.leaseToken;
      const taskId = claim.task.id;
      try {
        if (!this.env.AI || typeof this.env.AI.run !== "function") {
          throw new Error("Cloud AI is not configured for background task execution.");
        }
        const result = await runAgentTurn({
          env: this.env,
          stub: { fetch: request => this.fetch(request) },
          message: "Complete this user-approved task. Do not create another task.\nTitle: " +
            claim.task.title + "\nDetails: " + (claim.task.details || ""),
          allowTaskCreation: false
        });
        if (result.inferenceFailed) {
          throw new Error(result.inferenceError || "Cloud AI is temporarily unavailable or has reached its free usage limit.");
        }
        const sources = (result.sources || []).map(source => "- " + source.title + ": " + source.url).join("\n");
        const output = (result.reply + (sources ? "\n\nSources:\n" + sources : "")).slice(0, 12_000);
        const completeResponse = await this.fetch(new Request("https://state/tasks/" + taskId + "/complete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leaseToken, output })
        }));
        if (!completeResponse.ok) throw new Error("The approved task result could not be stored.");
      } catch (error) {
        await this.fetch(new Request("https://state/tasks/" + taskId + "/fail", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leaseToken, error: String(error.message || "Background task failed.").slice(0, 1000) })
        }));
      }
    }));

    // Typed read-only actions share the atomic approval-consumption and lease lifecycle.
    const pendingActions = (await this.state.storage.get("actions")) || [];
    const actionCandidates = pendingActions
      .filter(action => action.status === "approved_waiting_for_executor")
      .slice(0, 2);
    await Promise.all(actionCandidates.map(async candidate => {
      const claimResponse = await this.fetch(new Request(
        "https://state/actions/" + candidate.id + "/claim", { method: "POST" }
      ));
      if (!claimResponse.ok) return;
      const claim = await claimResponse.json();
      try {
        const approvalValue = await this.state.storage.get("actionApprovals");
        const approvals = approvalValue instanceof Map ? approvalValue : new Map(Object.entries(approvalValue || {}));
        const approval = approvals.get(candidate.id);
        const action = { ...candidate.proposal };
        const output = await executeApprovedReadOnlyAction({
          action,
          approval: { ...approval, usedAt: null },
          grantedScopes: approval?.grantedScopes || [],
          adapters: {
            search: ({ query }) => webSearch(query),
            open: ({ url }) => openUrl(url)
          }
        });
        const completed = await this.fetch(new Request(
          "https://state/actions/" + candidate.id + "/complete", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ leaseToken: claim.leaseToken, output })
          }
        ));
        if (!completed.ok) throw new Error("The approved action result could not be stored.");
      } catch (error) {
        await this.fetch(new Request("https://state/actions/" + candidate.id + "/fail", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            leaseToken: claim.leaseToken,
            error: String(error?.message || "Read-only action failed.").slice(0, 1000)
          })
        }));
      }
    }));

    await scheduleBackgroundAlarm(this.state.storage);
  }
}

function encodeBase64UrlText(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decodeBase64UrlText(value) {
  if (typeof value !== "string" || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("WebSocket ticket is malformed.");
  }
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function readResponseLimited(response, maxBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("Memoh response exceeded the configured size limit.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function configuredMemohBase(env) {
  let url;
  try { url = new URL(env.MEMOH_API_BASE_URL || ""); }
  catch { throw new Error("Memoh server is not configured."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      (url.port && url.port !== "443")) throw new Error("Memoh server configuration is invalid.");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

async function recordMemohRestAudit(stub, method, path, data) {
  let event = null;
  let entityId = path;
  const connector = path.match(/^\/bots\/([A-Za-z0-9_-]+)\/connectors\/([A-Za-z0-9_-]+)(?:\/reauth)?$/);
  const session = path.match(/^\/bots\/([A-Za-z0-9_-]+)\/sessions$/);
  if (method === "PATCH" && connector) {
    event = "connector.updated";
    entityId = connector[1] + ":" + connector[2];
  } else if (method === "DELETE" && connector) {
    event = "connector.disconnected";
    entityId = connector[1] + ":" + connector[2];
  } else if (method === "POST" && connector && path.endsWith("/reauth")) {
    event = "connector.reauth_requested";
    entityId = connector[1] + ":" + connector[2];
  } else if (method === "POST" && session) {
    event = "session.created";
    entityId = typeof data?.id === "string" ? data.id : session[1] + ":session";
  }
  if (!event) return;
  try {
    await stub.fetch(new Request("https://state/audit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event, entityId, status: "success" })
    }));
  } catch {
    // The upstream operation has already succeeded; do not misreport it as failed.
  }
}

async function getMemohCredential(env, stub, namespaceName) {
  if (!env.FREEDOM_ENCRYPTION_KEY) return { response: json({ error: "Server-side credential encryption is not configured." }, 503) };
  const stored = await stub.fetch(new Request("https://state/memoh/credential"));
  const storedData = await stored.json();
  const credential = storedData.credential;
  if (!credential?.envelope) return { response: json({ error: "Connect a Memoh account first." }, 409) };
  let token;
  try {
    token = await decryptSecret(credential.envelope, env.FREEDOM_ENCRYPTION_KEY, namespaceName + ":memoh");
  } catch {
    return { response: json({ error: "The saved Memoh credential could not be decrypted. Reconnect the account." }, 503) };
  }

  const expiresAt = Date.parse(credential.expiresAt || "");
  if (Number.isFinite(expiresAt) && expiresAt <= Date.now() + 120_000) {
    let base;
    try { base = configuredMemohBase(env); }
    catch { return { response: json({ error: "Memoh server is not configured as a valid HTTPS URL." }, 503) }; }
    let refreshed;
    try {
      refreshed = await fetch(base + "/auth/refresh", {
        method: "POST",
        headers: { authorization: "Bearer " + token, accept: "application/json" },
        credentials: "omit",
        redirect: "error",
        cache: "no-store"
      });
    } catch {
      return { response: json({ error: "Memoh session refresh could not be reached safely." }, 502) };
    }
    if (refreshed.status === 401) {
      await stub.fetch(new Request("https://state/memoh/credential", { method: "DELETE" }));
      await stub.fetch(new Request("https://state/audit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "memoh.disconnected", entityId: "account", status: "expired" })
      }));
      return { response: json({ error: "The saved Memoh session has expired. Reconnect the account." }, 401) };
    }
    if (!refreshed.ok) return { response: json({ error: "Memoh session refresh failed." }, 502) };
    let refreshData;
    try { refreshData = JSON.parse(await readResponseLimited(refreshed, 32_768)); }
    catch { return { response: json({ error: "Memoh returned an invalid session refresh response." }, 502) }; }
    const nextExpiry = typeof refreshData?.expires_at === "string" ? refreshData.expires_at : "";
    if (typeof refreshData?.access_token !== "string" || !refreshData.access_token ||
        refreshData.access_token.length > 32_768 || !Number.isFinite(Date.parse(nextExpiry)) ||
        Date.parse(nextExpiry) <= Date.now()) {
      return { response: json({ error: "Memoh returned an invalid refreshed session." }, 502) };
    }
    try {
      const envelope = await encryptSecret(refreshData.access_token, env.FREEDOM_ENCRYPTION_KEY, namespaceName + ":memoh");
      await stub.fetch(new Request("https://state/memoh/credential", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connectedAt: credential.connectedAt, sessionId: credential.sessionId, expiresAt: nextExpiry, envelope })
      }));
    } catch {
      return { response: json({ error: "The refreshed Memoh session could not be stored safely." }, 502) };
    }
    token = refreshData.access_token;
  }
  return { token, connectedAt: credential.connectedAt, sessionId: credential.sessionId };
}

async function proxyMemohRequest(env, stub, namespaceName, path, { method = "GET", body } = {}) {
  let base;
  try { base = configuredMemohBase(env); }
  catch { return json({ error: "Memoh server is not configured as a valid HTTPS URL." }, 503); }
  const credential = await getMemohCredential(env, stub, namespaceName);
  if (credential.response) return credential.response;
  const token = credential.token;
  try {
    const upstream = await fetch(base + path, {
      method,
      headers: {
        authorization: "Bearer " + token,
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      credentials: "omit",
      redirect: "error",
      cache: "no-store"
    });
    if (upstream.status === 204) {
      await recordMemohRestAudit(stub, method, path, null);
      return json({ ok: true });
    }
    if (!upstream.ok) {
      if (upstream.status === 401) {
        await stub.fetch(new Request("https://state/memoh/credential", { method: "DELETE" }));
        await stub.fetch(new Request("https://state/audit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: "memoh.disconnected", entityId: "account", status: "expired" })
        }));
        return json({ error: "The saved Memoh session has expired. Reconnect the account." }, 401);
      }
      return json({ error: "Memoh API request failed." }, 502);
    }
    const raw = await readResponseLimited(upstream, 128_000);
    let data;
    try { data = JSON.parse(raw); }
    catch { return json({ error: "Memoh returned an invalid response." }, 502); }
    await recordMemohRestAudit(stub, method, path, data);
    return json(data, upstream.status);
  } catch {
    return json({ error: "Memoh could not be reached safely." }, 502);
  }
}

function parseMemohLimit(value) {
  if (value === null || !/^(?:[1-9]|[12][0-9]|30)$/.test(value)) return null;
  return Number(value);
}

async function readBodyLimited(request, maxBytes) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

function bridgeWebSockets(left, right, { onClientMessage, onServerMessage } = {}) {
  const maxFrameBytes = 512 * 1024;
  const maxBufferedBytes = 1024 * 1024;
  const frameBytes = data => {
    if (typeof data === "string") return new TextEncoder().encode(data).byteLength;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return data.byteLength;
    return Infinity;
  };
  const relay = (source, target, observe) => {
    source.addEventListener("message", event => {
      try {
        const observed = observe?.(event.data);
        if (observed && typeof observed.catch === "function") observed.catch(() => {});
      } catch {}
      if (target.readyState !== 1) return;
      if (frameBytes(event.data) > maxFrameBytes) {
        try { source.close(1009, "Message too large"); } catch {}
        try { target.close(1009, "Message too large"); } catch {}
        return;
      }
      if (target.bufferedAmount > maxBufferedBytes) {
        try { source.close(1013, "Relay backpressure"); } catch {}
        try { target.close(1013, "Relay backpressure"); } catch {}
        return;
      }
      try { target.send(event.data); }
      catch {
        try { source.close(1011, "WebSocket relay failed"); } catch {}
        try { target.close(1011, "WebSocket relay failed"); } catch {}
      }
    });
    source.addEventListener("close", event => {
      if (target.readyState < 2) {
        const code = event.code === 1000 || (event.code >= 3000 && event.code <= 4999)
          ? event.code : 1011;
        try { target.close(code, ""); } catch {}
      }
    });
    source.addEventListener("error", () => {
      if (target.readyState < 2) {
        try { target.close(1011, "WebSocket relay failed"); } catch {}
      }
    });
  };
  relay(left, right, onClientMessage);
  relay(right, left, onServerMessage);
}

function auditMemohToolDecision(stub, direction, data) {
  if (typeof data !== "string" || data.length > 64 * 1024) return;
  let message;
  try { message = JSON.parse(data); }
  catch { return; }
  let event = null;
  let entityId = null;
  let status = null;
  if (direction === "server" && message?.type === "tool" &&
      message.approval?.status === "pending" &&
      typeof message.approval.approval_id === "string") {
    event = "memoh.tool_approval_requested";
    entityId = message.approval.approval_id;
    status = "pending";
  } else if (direction === "client" && message?.type === "tool_approval_response" &&
      typeof message.decision_id === "string" &&
      (message.decision === "approve" || message.decision === "reject")) {
    event = message.decision === "approve" ? "memoh.tool_approved" : "memoh.tool_rejected";
    entityId = message.decision_id;
    status = message.decision;
  }
  if (!event) return;
  return stub.fetch(new Request("https://state/audit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event, entityId, status })
  }));
}

async function handleMemohWebSocket(request, env, botId) {
  if (new URL(request.url).search) {
    return json({ error: "WebSocket URL query parameters are not allowed." }, 400);
  }
  if (!env.FREEDOM_APP_ORIGIN || request.headers.get("origin") !== env.FREEDOM_APP_ORIGIN) {
    return json({ error: "WebSocket origin is not allowed." }, 403);
  }
  if ((request.headers.get("upgrade") || "").toLowerCase() !== "websocket") {
    return json({ error: "WebSocket upgrade is required." }, 426);
  }
  if (!env.FREEDOM_ENCRYPTION_KEY) return json({ error: "Server-side credential encryption is not configured." }, 503);

  const protocols = (request.headers.get("sec-websocket-protocol") || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  const authProtocol = protocols.find(value => value.startsWith("freedom-auth."));
  if (protocols.length !== 2 || !protocols.includes("freedom-chat-v1") ||
      !authProtocol || authProtocol.length > 4096) {
    return json({ error: "A valid one-time Freedom WebSocket ticket is required." }, 401);
  }

  let payload;
  try {
    const envelope = JSON.parse(decodeBase64UrlText(authProtocol.slice("freedom-auth.".length)));
    payload = JSON.parse(await decryptSecret(envelope, env.FREEDOM_ENCRYPTION_KEY, "memoh-ws-ticket"));
  } catch {
    return json({ error: "WebSocket ticket is invalid or expired." }, 401);
  }
  const now = Date.now();
  if (!payload || payload.botId !== botId ||
      typeof payload.namespaceName !== "string" || !/^user-[a-f0-9]{64}$/.test(payload.namespaceName) ||
      typeof payload.credentialVersion !== "string" ||
      typeof payload.sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(payload.sessionId) ||
      typeof payload.nonce !== "string" || !/^[0-9a-f-]{36}$/i.test(payload.nonce) ||
      !Number.isFinite(payload.expiresAt) || payload.expiresAt <= now || payload.expiresAt > now + 30_000) {
    return json({ error: "WebSocket ticket is invalid or expired." }, 401);
  }

  const userId = env.FREEDOM_STATE.idFromName(payload.namespaceName);
  const stub = env.FREEDOM_STATE.get(userId);
  const consumed = await stub.fetch(new Request("https://state/memoh/ws-ticket/consume", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nonce: payload.nonce, expiresAt: payload.expiresAt })
  }));
  if (!consumed.ok) return json({ error: "WebSocket ticket is expired or already used." }, 401);

  const stored = await stub.fetch(new Request("https://state/memoh/credential"));
  const data = await stored.json();
  if (!data.credential?.envelope || data.credential.envelope.iv !== payload.credentialVersion) {
    return json({ error: "Memoh account changed after this WebSocket ticket was issued." }, 409);
  }
  const credential = await getMemohCredential(env, stub, payload.namespaceName);
  if (credential.response) return credential.response;
  if (credential.sessionId !== payload.sessionId) {
    return json({ error: "Memoh account changed after this WebSocket ticket was issued." }, 409);
  }
  const token = credential.token;
  let base;
  try { base = configuredMemohBase(env); }
  catch { return json({ error: "Memoh server is not configured as a valid HTTPS URL." }, 503); }

  try {
    const upstreamUrl = base + "/bots/" + encodeURIComponent(botId) + "/web/ws";
    const upstream = await fetch(upstreamUrl, {
      headers: {
        upgrade: "websocket",
        authorization: "Bearer " + token,
        origin: new URL(base).origin
      },
      credentials: "omit",
      redirect: "error",
      cache: "no-store"
    });
    if (upstream.status !== 101 || !upstream.webSocket) {
      if (upstream.status === 401) {
        await stub.fetch(new Request("https://state/memoh/credential", { method: "DELETE" }));
        await stub.fetch(new Request("https://state/audit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: "memoh.disconnected", entityId: "account", status: "expired" })
        }));
        return json({ error: "The saved Memoh session has expired. Reconnect the account." }, 401);
      }
      return json({ error: "Memoh WebSocket connection could not be established." }, 502);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    upstream.webSocket.accept();
    bridgeWebSockets(server, upstream.webSocket, {
      onClientMessage: data => auditMemohToolDecision(stub, "client", data),
      onServerMessage: data => auditMemohToolDecision(stub, "server", data)
    });
    try {
      await stub.fetch(new Request("https://state/audit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "memoh.chat_connected", entityId: botId, status: "connected" })
      }));
    } catch {}
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: {
        "sec-websocket-protocol": "freedom-chat-v1",
        "cache-control": "no-store"
      }
    });
  } catch {
    return json({ error: "Memoh WebSocket connection could not be established safely." }, 502);
  }
}

function memohRouteMethods(path) {
  if (path === "/memoh/session") return ["GET", "POST", "DELETE"];
  if (path === "/memoh/ws-ticket") return ["POST"];
  if (path === "/memoh/bots") return ["GET"];
  if (/^\/memoh\/bots\/[A-Za-z0-9_-]+\/sessions$/.test(path)) return ["GET", "POST"];
  if (/^\/memoh\/bots\/[A-Za-z0-9_-]+\/messages$/.test(path)) return ["GET"];
  if (/^\/memoh\/bots\/[A-Za-z0-9_-]+\/connectors$/.test(path)) return ["GET"];
  if (/^\/memoh\/bots\/[A-Za-z0-9_-]+\/connectors\/[A-Za-z0-9_-]+\/reauth$/.test(path)) return ["POST"];
  if (/^\/memoh\/bots\/[A-Za-z0-9_-]+\/connectors\/[A-Za-z0-9_-]+$/.test(path)) return ["PATCH", "DELETE"];
  return null;
}

// Browsers attach Origin to cross-origin requests, so the PWA always sends one.
// A missing Origin therefore identifies a non-browser client such as the native
// iOS app. Those requests authenticate with a bearer ID token rather than an
// ambient cookie, so a missing Origin is not a CSRF vector; a mismatched Origin
// is still rejected so a web page can never drive the API with a foreign origin.
function isAllowedRequestOrigin(request, env) {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  return Boolean(env.FREEDOM_APP_ORIGIN) && origin === env.FREEDOM_APP_ORIGIN;
}

function withCors(response, request, env) {
  const origin = request.headers.get("origin");
  if (!origin || !env.FREEDOM_APP_ORIGIN || origin !== env.FREEDOM_APP_ORIGIN) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", env.FREEDOM_APP_ORIGIN);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
  headers.set("access-control-allow-headers", "Authorization, Content-Type, Idempotency-Key");
  headers.set("access-control-max-age", "600");
  headers.append("vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const respond = response => withCors(response, request, env);
    if (request.method === "OPTIONS") {
      if (!env.FREEDOM_APP_ORIGIN || request.headers.get("origin") !== env.FREEDOM_APP_ORIGIN) {
        return respond(json({ error: "Origin is not allowed." }, 403));
      }
      const memohMethods = memohRouteMethods(url.pathname);
      const actionApprovalRoute = /^\/actions\/[\w-]+\/(approve|cancel)$/.test(url.pathname);
      const routeMethods = url.pathname === "/agent/chat" || url.pathname === "/agent/image"
        ? ["POST"]
        : url.pathname === "/agent/conversations"
          ? ["GET"]
          : /^\/agent\/conversations\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname)
            ? ["DELETE"]
          : url.pathname === "/agent/history"
            ? ["GET", "POST"]
          : url.pathname === "/account/export" || url.pathname === "/improvements" || url.pathname === "/code-patches"
        ? ["GET"]
        : url.pathname === "/actions"
        ? ["GET", "POST"]
        : url.pathname === "/audit"
          ? ["GET"]
          : actionApprovalRoute
          ? ["POST"]
          : url.pathname === "/tasks"
            ? ["GET", "POST"]
        : url.pathname === "/heartbeat"
          ? ["GET"]
          : url.pathname === "/account/data"
            ? ["DELETE"]
            : memohMethods || (url.pathname.startsWith("/tasks/") && url.pathname.split("/").length === 4 &&
              (/\/(approve|cancel|claim|renew|complete|fail|retry)$/.test(url.pathname)) ? ["POST"] : []);
      if (!routeMethods.length) return respond(json({ error: "Not found." }, 404));
      const requestedMethod = (request.headers.get("access-control-request-method") || "").toUpperCase();
      if (!routeMethods.includes(requestedMethod)) {
        return respond(json({ error: "Requested method is not allowed for this route." }, 405));
      }
      const allowedHeaders = new Set(["authorization", "content-type", "idempotency-key"]);
      const requestedHeaders = (request.headers.get("access-control-request-headers") || "")
        .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
      if (requestedHeaders.some(header => !allowedHeaders.has(header))) {
        return respond(json({ error: "Requested header is not allowed." }, 403));
      }
      return new Response(null, { status: 204, headers: {
        "access-control-allow-origin": env.FREEDOM_APP_ORIGIN,
        "access-control-allow-credentials": "true",
        "access-control-allow-methods": routeMethods.join(", ") + ", OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, Idempotency-Key",
        "access-control-max-age": "600",
        "vary": "Origin"
      } });
    }
    if (url.pathname === "/automation/code-patches/claim" || url.pathname === "/automation/code-patches/complete") {
      if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
      const bearer = request.headers.get("authorization") || "";
      const token = bearer.startsWith("Bearer ") ? bearer.slice(7) : "";
      const runner = await verifyFreedomRunnerToken(token);
      if (!runner) return json({ error: "A valid Project Freedom GitHub Actions identity is required." }, 401);
      const queueId = env.FREEDOM_STATE.idFromName("automation-code-patch-queue");
      const queueStub = env.FREEDOM_STATE.get(queueId);
      const consumed = await queueStub.fetch(new Request("https://state/automation/oidc/consume", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jti: runner.jti, expiresAt: runner.expiresAt })
      }));
      if (!consumed.ok) return json({ error: "GitHub Actions identity token was already used or is invalid." }, 401);
      if (url.pathname.endsWith("/claim")) {
        const claimed = await queueStub.fetch(new Request("https://state/automation/code-patches/claim", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ runnerRunId: runner.runId })
        }));
        const claimData = await claimed.clone().json();
        if (claimData.candidate?.ownerNamespace && /^user-[a-f0-9]{64}$/.test(claimData.candidate.ownerNamespace)) {
          const ownerId = env.FREEDOM_STATE.idFromName(claimData.candidate.ownerNamespace);
          const ownerStub = env.FREEDOM_STATE.get(ownerId);
          await ownerStub.fetch(new Request("https://state/code-patches/" + claimData.candidate.id + "/status", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ status: "validating", message: "The isolated runner has claimed this candidate and is testing it." })
          }));
        }
        return claimed;
      }
      const raw = await readBodyLimited(request, 4096);
      if (raw === null) return json({ error: "Completion payload exceeds the 4 KB limit." }, 413);
      let body;
      try { body = JSON.parse(raw || ""); } catch { return json({ error: "Invalid completion payload." }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid completion payload." }, 400);
      body.runnerRunId = runner.runId;
      const completed = await queueStub.fetch(new Request("https://state/automation/code-patches/complete", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
      }));
      const outcome = await completed.clone().json();
      if (completed.ok && outcome.ownerNamespace && /^user-[a-f0-9]{64}$/.test(outcome.ownerNamespace)) {
        const ownerId = env.FREEDOM_STATE.idFromName(outcome.ownerNamespace);
        const ownerStub = env.FREEDOM_STATE.get(ownerId);
        await ownerStub.fetch(new Request("https://state/code-patches/" + outcome.id + "/status", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: outcome.status, message: outcome.message,
            pullRequestUrl: outcome.pullRequestUrl || undefined, workflowRunUrl: outcome.workflowRunUrl || undefined })
        }));
      }
      return completed;
    }
    const firebaseProjectConfigured = typeof env.FIREBASE_PROJECT_ID === "string" && /^[a-z0-9][a-z0-9-]{4,28}[a-z0-9]$/.test(env.FIREBASE_PROJECT_ID);
    const firebaseAllowedEmails = typeof env.FIREBASE_ALLOWED_EMAILS === "string"
      ? env.FIREBASE_ALLOWED_EMAILS.split(",").map(value => value.trim().toLowerCase()).filter(Boolean)
      : [];
    const firebaseConfigured = firebaseProjectConfigured && firebaseAllowedEmails.length > 0;
    const firebasePartiallyConfigured = firebaseProjectConfigured && !firebaseAllowedEmails.length;
    const accessDomainConfigured = typeof env.CF_ACCESS_TEAM_DOMAIN === "string" && env.CF_ACCESS_TEAM_DOMAIN.length > 0;
    const accessAudienceConfigured = typeof env.CF_ACCESS_AUD === "string" && env.CF_ACCESS_AUD.length > 0;
    const accessConfigured = accessDomainConfigured && accessAudienceConfigured;
    const accessPartiallyConfigured = accessDomainConfigured !== accessAudienceConfigured;
    const perUserAuthConfigured = firebaseConfigured || accessConfigured;
    if (url.pathname === "/health" && request.method === "GET") {
      return respond(json({
        ok: true,
        service: "project-freedom-agent",
        // Backward-compatible indicator: no consequential side-effect executor is enabled.
        executorConfigured: false,
        readOnlyActionExecutorConfigured: true,
        externalSideEffectExecutorConfigured: false,
        deploymentMode: firebaseConfigured ? "firebase-per-user" : accessConfigured ? "cloudflare-access-per-user" : firebasePartiallyConfigured ? "firebase-auth-incomplete" :
          env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE === "true" ? "single-user-prototype" : "disabled",
        taskApiUserIsolationConfigured: perUserAuthConfigured,
        multiUserReady: false
      }));
    }

    const memohWebSocketMatch = url.pathname.match(/^\/memoh\/bots\/([A-Za-z0-9_-]+)\/web\/ws$/);
    // This route intentionally relies on a short-lived, single-use ticket
    // issued through the Access-protected endpoint, not a browser Memoh token.
    if (memohWebSocketMatch && request.method === "GET") {
      return handleMemohWebSocket(request, env, memohWebSocketMatch[1]);
    }

    let namespaceName;
    if (firebaseConfigured) {
      if (!isAllowedRequestOrigin(request, env)) {
        return respond(json({ error: "Request origin is not allowed." }, 403));
      }
      const authorization = request.headers.get("authorization") || "";
      const match = authorization.match(/^Bearer (.+)$/);
      const principal = await verifyFirebaseIdToken(match?.[1], { projectId: env.FIREBASE_PROJECT_ID });
      if (!principal) return respond(json({ error: "A valid Firebase sign-in is required." }, 401));
      if (!principal.email || !firebaseAllowedEmails.includes(principal.email.toLowerCase())) {
        return respond(json({ error: "This verified Firebase account is not on the Project Freedom access list." }, 403));
      }
      const userBytes = new TextEncoder().encode(principal.userId);
      const userDigest = await crypto.subtle.digest("SHA-256", userBytes);
      const userKey = [...new Uint8Array(userDigest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      namespaceName = "user-" + userKey;
    } else if (accessConfigured) {
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) &&
          request.headers.get("origin") !== env.FREEDOM_APP_ORIGIN) {
        return respond(json({ error: "Mutation origin is not allowed." }, 403));
      }
      const assertion = request.headers.get("cf-access-jwt-assertion");
      const principal = await verifyCloudflareAccessJwt(assertion, {
        teamDomain: env.CF_ACCESS_TEAM_DOMAIN,
        audience: env.CF_ACCESS_AUD
      });
      if (!principal) return respond(json({ error: "A valid Cloudflare Access identity is required." }, 401));
      const userBytes = new TextEncoder().encode(principal.userId);
      const userDigest = await crypto.subtle.digest("SHA-256", userBytes);
      const userKey = [...new Uint8Array(userDigest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      namespaceName = "user-" + userKey;
    } else {
      if (firebasePartiallyConfigured) {
        return respond(json({ error: "Firebase authentication is incomplete. Configure FIREBASE_ALLOWED_EMAILS with the verified email address(es) allowed to use this Worker." }, 503));
      }
      if (accessPartiallyConfigured) {
        return respond(json({ error: "Cloudflare Access configuration is incomplete; both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are required." }, 503));
      }
      // Fail closed by default. This shared-token/global-namespace prototype
      // is available only through an explicit isolated-testing opt-in.
      if (env.FREEDOM_ENABLE_SINGLE_USER_PROTOTYPE !== "true") {
        return respond(json({ error: "This Worker is disabled. Configure Cloudflare Access for per-user isolation; the single-user prototype requires explicit opt-in." }, 503));
      }
      if (!env.FREEDOM_API_TOKEN) return respond(json({ error: "Server is not configured: FREEDOM_API_TOKEN is missing." }, 503));
      if (request.headers.get("authorization") !== "Bearer " + env.FREEDOM_API_TOKEN) return respond(json({ error: "Unauthorized." }, 401));
      namespaceName = "primary";
    }
    const id = env.FREEDOM_STATE.idFromName(namespaceName);
    const stub = env.FREEDOM_STATE.get(id);
    const publicConversationDeleteMatch = url.pathname.match(/^\/agent\/conversations\/([A-Za-z0-9_-]{1,64})$/);
    if (publicConversationDeleteMatch && request.method === "DELETE") {
      if (!perUserAuthConfigured) return respond(json({ error: "Cloud conversations require per-user authentication." }, 403));
      return respond(await stub.fetch(new Request("https://state/agent/conversations/" + publicConversationDeleteMatch[1], { method: "DELETE" })));
    }
    if (url.pathname === "/agent/conversations" && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Cloud conversations require per-user authentication." }, 403));
      return respond(await stub.fetch(new Request("https://state/agent/conversations")));
    }
    if (url.pathname === "/agent/history" && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Cloud agent history requires per-user authentication." }, 403));
      const conversationId = url.searchParams.get("conversationId");
      const suffix = conversationId ? "?conversationId=" + encodeURIComponent(conversationId) : "";
      return respond(await stub.fetch(new Request("https://state/agent/history" + suffix)));
    }
    if (url.pathname === "/agent/history" && request.method === "POST") {
      if (!perUserAuthConfigured) return respond(json({ error: "Cloud agent history requires per-user authentication." }, 403));
      const raw = await readBodyLimited(request, 65_536);
      if (raw === null) return respond(json({ error: "Cloud agent history exceeds the 64 KB limit." }, 413));
      return respond(await stub.fetch(new Request("https://state/agent/history", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw
      })));
    }
    if (url.pathname === "/code-patches" && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Code candidates require per-user authentication." }, 403));
      return respond(await stub.fetch(new Request("https://state/code-patches")));
    }
    if (url.pathname === "/improvements" && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Improvement proposals require per-user authentication." }, 403));
      return respond(await stub.fetch(new Request("https://state/improvements")));
    }
    if (url.pathname === "/agent/image" && request.method === "POST") {
      if (!perUserAuthConfigured) return respond(json({ error: "Cloud image generation requires per-user authentication." }, 403));
      if (!env.AI || typeof env.AI.run !== "function") return respond(json({ error: "Cloud image generation is not enabled on this Worker yet." }, 503));
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const raw = await readBodyLimited(request, 8192);
      if (raw === null) return respond(json({ error: "Image prompt exceeds the 8 KB request limit." }, 413));
      let body;
      try { body = JSON.parse(raw || ""); }
      catch { return respond(json({ error: "Image request must be valid JSON." }, 400)); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.prompt !== "string" || body.prompt.trim().length < 3 || body.prompt.length > 1500 ||
          Object.keys(body).some(key => key !== "prompt")) {
        return respond(json({ error: "Image request must contain only a prompt of 3–1,500 characters." }, 400));
      }
      const limited = await stub.fetch(new Request("https://state/agent/image-rate-limit", { method: "POST" }));
      if (limited.status === 429) return respond(json(await limited.json(), 429));
      try {
        const result = await generateAgentImage({ env, prompt: body.prompt });
        await stub.fetch(new Request("https://state/audit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: "agent.turn", entityId: crypto.randomUUID(), status: "image_generated" })
        }));
        return respond(json(result));
      } catch (error) {
        const message = error.message || "Cloud image generation failed.";
        const status = /quota|daily allowance|exceed(ed)? the free|rate limit/i.test(message) ? 429 : 502;
        return respond(json({ error: message }, status));
      }
    }
    if (url.pathname === "/agent/chat" && request.method === "POST") {
      if (!perUserAuthConfigured) return respond(json({ error: "Cloud agent chat requires per-user authentication." }, 403));
      if (!env.AI || typeof env.AI.run !== "function") return respond(json({ error: "Cloud AI is not enabled on this Worker yet." }, 503));
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const raw = await readBodyLimited(request, 65_536);
      if (raw === null) return respond(json({ error: "Cloud agent message exceeds the 64 KB limit." }, 413));
      let body;
      try { body = JSON.parse(raw || ""); }
      catch { return respond(json({ error: "Cloud agent message must be valid JSON." }, 400)); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.message !== "string" || !body.message.trim() || body.message.length > 12_000 ||
          Object.keys(body).some(key => !["message", "conversationId"].includes(key)) ||
          (body.conversationId !== undefined &&
            (typeof body.conversationId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.conversationId)))) {
        return respond(json({ error: "Cloud agent message must contain a message of 1–12,000 characters and an optional valid conversation ID." }, 400));
      }
      const conversationId = body.conversationId || "default";
      const limited = await stub.fetch(new Request("https://state/agent/rate-limit", { method: "POST" }));
      if (limited.status === 429) return respond(json(await limited.json(), 429));
      const historyResponse = await stub.fetch(new Request("https://state/agent/history?conversationId=" + encodeURIComponent(conversationId)));
      const historyData = await historyResponse.json();
      try {
        const result = await runAgentTurn({ env, stub, history: historyData.messages || [], message: body.message, userId: namespaceName });
        const messages = [
          ...(historyData.messages || []),
          { role: "user", content: body.message.trim() },
          { role: "assistant", content: result.reply }
        ].slice(-40);
        await stub.fetch(new Request("https://state/agent/history", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ conversationId, messages })
        }));
        await stub.fetch(new Request("https://state/audit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: "agent.turn", entityId: crypto.randomUUID(), status: "completed" })
        }));
        return respond(json(result));
      } catch (error) {
        const message = error.message || "Cloud agent request failed.";
        const status = /quota|daily allowance|exceed(ed)? the free|rate limit/i.test(message) ? 429 : 502;
        return respond(json({ error: message }, status));
      }
    }
    if (url.pathname === "/account/export" && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Account data export requires per-user authentication." }, 403));
      return respond(await stub.fetch(new Request("https://state/account/export")));
    }
    if (url.pathname === "/account/data" && request.method === "DELETE") {
      if (!perUserAuthConfigured) return respond(json({ error: "Account data deletion requires per-user authentication." }, 403));
      return respond(await stub.fetch(new Request("https://state/account/data", { method: "DELETE" })));
    }
    if (url.pathname === "/memoh/ws-ticket" && request.method === "POST") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh WebSocket tickets require per-user authentication." }, 403));
      if (!env.FREEDOM_ENCRYPTION_KEY) return respond(json({ error: "Server-side credential encryption is not configured." }, 503));
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const raw = await readBodyLimited(request, 2048);
      if (raw === null) return respond(json({ error: "WebSocket ticket request exceeds the 2 KB limit." }, 413));
      let body;
      try { body = JSON.parse(raw); }
      catch { return respond(json({ error: "WebSocket ticket request must be valid JSON." }, 400)); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).length !== 1 || Object.keys(body)[0] !== "botId" ||
          typeof body.botId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body.botId)) {
        return respond(json({ error: "Bot ID is invalid." }, 400));
      }
      const stored = await stub.fetch(new Request("https://state/memoh/credential"));
      const credential = await stored.json();
      if (!credential.credential?.envelope) return respond(json({ error: "Connect a Memoh account first." }, 409));
      const rateLimit = await stub.fetch(new Request("https://state/memoh/ws-ticket/issue", { method: "POST" }));
      if (rateLimit.status === 429) return respond(json({ error: "Too many WebSocket tickets. Wait before reconnecting." }, 429));
      const expiresAt = Date.now() + 30_000;
      const payload = {
        namespaceName,
        botId: body.botId,
        credentialVersion: credential.credential.envelope.iv,
        sessionId: credential.credential.sessionId,
        expiresAt,
        nonce: crypto.randomUUID()
      };
      const envelope = await encryptSecret(JSON.stringify(payload), env.FREEDOM_ENCRYPTION_KEY, "memoh-ws-ticket");
      return respond(json({ ticket: encodeBase64UrlText(JSON.stringify(envelope)), expiresAt }));
    }
    if (url.pathname === "/memoh/session" && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh server-side sessions require per-user authentication." }, 403));
      const stored = await (await stub.fetch(new Request("https://state/memoh/credential"))).json();
      return respond(json({
        connected: Boolean(stored.credential),
        connectedAt: stored.credential?.connectedAt || null,
        baseUrl: stored.credential ? env.MEMOH_API_BASE_URL : null
      }));
    }
    if (url.pathname === "/memoh/session" && request.method === "DELETE") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh server-side sessions require per-user authentication." }, 403));
      await stub.fetch(new Request("https://state/memoh/credential", { method: "DELETE" }));
      await stub.fetch(new Request("https://state/audit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "memoh.disconnected", entityId: "account", status: "disconnected" })
      }));
      return respond(json({ ok: true, disconnected: true }));
    }
    if (url.pathname === "/memoh/session" && request.method === "POST") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh server-side sessions require per-user authentication." }, 403));
      const contentType = request.headers.get("content-type") || "";
      if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return respond(json({ error: "Content-Type must be application/json." }, 415));
      if (!env.FREEDOM_ENCRYPTION_KEY) return respond(json({ error: "Server-side credential encryption is not configured." }, 503));
      let login;
      try { login = await readBodyLimited(request, 8192); }
      catch { return respond(json({ error: "Login request could not be read." }, 400)); }
      if (login === null) return respond(json({ error: "Login request exceeds the 8 KB limit." }, 413));
      let credentials;
      try { credentials = JSON.parse(login || ""); }
      catch { return respond(json({ error: "Login request must be valid JSON." }, 400)); }
      if (!credentials || typeof credentials !== "object" || Array.isArray(credentials) ||
          typeof credentials.username !== "string" || !credentials.username.trim() || credentials.username.length > 256 ||
          typeof credentials.password !== "string" || !credentials.password || credentials.password.length > 1024) {
        return respond(json({ error: "A valid username and password are required." }, 400));
      }
      let memohBase;
      try { memohBase = configuredMemohBase(env); }
      catch {
        return respond(json({ error: "Server Memoh API base URL is not configured as a valid HTTPS URL." }, 503));
      }
      const attempt = await stub.fetch(new Request("https://state/memoh/login-attempt", { method: "POST" }));
      if (attempt.status === 429) return respond(json({ error: "Too many Memoh sign-in attempts. Try again in 15 minutes." }, 429));
      try {
        const upstream = await fetch(memohBase + "/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: credentials.username.trim(), password: credentials.password }),
          redirect: "error",
          credentials: "omit",
          cache: "no-store"
        });
        if (!upstream.ok) {
          return respond(json({ error: "Memoh sign-in failed. Check the account and server configuration." }, 401));
        }
        let data;
        try { data = JSON.parse(await readResponseLimited(upstream, 32_768)); }
        catch { return respond(json({ error: "Memoh returned an invalid sign-in response." }, 502)); }
        if (!data || typeof data.access_token !== "string" ||
            !data.access_token || data.access_token.length > 32_768) {
          return respond(json({ error: "Memoh sign-in failed. Check the account and server configuration." }, 401));
        }
        const expiresAt = typeof data.expires_at === "string" ? data.expires_at : "";
        if (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) {
          return respond(json({ error: "Memoh returned an invalid session expiry." }, 502));
        }
        const envelope = await encryptSecret(data.access_token, env.FREEDOM_ENCRYPTION_KEY, namespaceName + ":memoh");
        await stub.fetch(new Request("https://state/memoh/credential", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectedAt: new Date().toISOString(), sessionId: crypto.randomUUID(), expiresAt, envelope })
        }));
        await stub.fetch(new Request("https://state/audit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: "memoh.connected", entityId: "account", status: "connected" })
        }));
        return respond(json({ ok: true, connected: true }));
      } catch {
        return respond(json({ error: "Memoh could not be reached or its session could not be stored." }, 502));
      }
    }
    if (url.pathname === "/memoh/bots" && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      if (url.search) return respond(json({ error: "Memoh bot query parameters are not supported." }, 400));
      return respond(await proxyMemohRequest(env, stub, namespaceName, "/bots"));
    }
    const sessionsMatch = url.pathname.match(/^\/memoh\/bots\/([A-Za-z0-9_-]+)\/sessions$/);
    if (sessionsMatch && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      const allowedQuery = new Set(["types", "limit"]);
      if ([...url.searchParams.keys()].some(key => !allowedQuery.has(key)) ||
          url.searchParams.getAll("types").length > 1 || url.searchParams.getAll("limit").length > 1) {
        return respond(json({ error: "Memoh session query is invalid." }, 400));
      }
      const types = url.searchParams.get("types") || "chat";
      const limit = url.searchParams.has("limit") ? parseMemohLimit(url.searchParams.get("limit")) : 30;
      if (types !== "chat" || !limit) return respond(json({ error: "Memoh session query is invalid." }, 400));
      const path = "/bots/" + encodeURIComponent(sessionsMatch[1]) + "/sessions?types=chat&limit=" + limit;
      const proxied = await proxyMemohRequest(env, stub, namespaceName, path);
      if (proxied.ok) await recordMemohRestAudit(stub, "GET", path, await proxied.clone().json().catch(() => ({})));
      return respond(proxied);
    }
    if (sessionsMatch && request.method === "POST") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const raw = await readBodyLimited(request, 4096);
      if (raw === null) return respond(json({ error: "Session request exceeds the 4 KB limit." }, 413));
      let body;
      try { body = JSON.parse(raw || ""); }
      catch { return respond(json({ error: "Session request must be valid JSON." }, 400)); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.title !== "string" || !body.title.trim() || body.title.length > 200 ||
          body.channel_type !== "local" || body.type !== "chat") {
        return respond(json({ error: "Session request is invalid." }, 400));
      }
      const path = "/bots/" + encodeURIComponent(sessionsMatch[1]) + "/sessions";
      const proxied = await proxyMemohRequest(env, stub, namespaceName, path,
        { method: "POST", body: { title: body.title.trim(), channel_type: "local", type: "chat" } });
      if (proxied.ok) await recordMemohRestAudit(stub, "POST", path, await proxied.clone().json().catch(() => ({})));
      return respond(proxied);
    }
    const messagesMatch = url.pathname.match(/^\/memoh\/bots\/([A-Za-z0-9_-]+)\/messages$/);
    if (messagesMatch && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      const allowedQuery = new Set(["session_id", "limit"]);
      const sessionId = url.searchParams.get("session_id");
      const limit = url.searchParams.has("limit") ? parseMemohLimit(url.searchParams.get("limit")) : 30;
      if ([...url.searchParams.keys()].some(key => !allowedQuery.has(key)) ||
          url.searchParams.getAll("session_id").length !== 1 || url.searchParams.getAll("limit").length > 1 ||
          typeof sessionId !== "string" || !sessionId || sessionId.length > 256 || !limit) {
        return respond(json({ error: "Memoh message query is invalid." }, 400));
      }
      const query = "?session_id=" + encodeURIComponent(sessionId) + "&limit=" + limit;
      return respond(await proxyMemohRequest(env, stub, namespaceName,
        "/bots/" + encodeURIComponent(messagesMatch[1]) + "/messages" + query));
    }
    const connectorsMatch = url.pathname.match(/^\/memoh\/bots\/([A-Za-z0-9_-]+)\/connectors$/);
    if (connectorsMatch && request.method === "GET") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      return respond(await proxyMemohRequest(env, stub, namespaceName,
        "/bots/" + encodeURIComponent(connectorsMatch[1]) + "/connectors"));
    }
    const reauthMatch = url.pathname.match(/^\/memoh\/bots\/([A-Za-z0-9_-]+)\/connectors\/([A-Za-z0-9_-]+)\/reauth$/);
    if (reauthMatch && request.method === "POST") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      const path = "/bots/" + encodeURIComponent(reauthMatch[1]) + "/connectors/" + encodeURIComponent(reauthMatch[2]) + "/reauth";
      const proxied = await proxyMemohRequest(env, stub, namespaceName, path, { method: "POST" });
      if (proxied.ok) await recordMemohRestAudit(stub, "POST", path, await proxied.clone().json().catch(() => ({})));
      return respond(proxied);
    }
    const connectorMatch = url.pathname.match(/^\/memoh\/bots\/([A-Za-z0-9_-]+)\/connectors\/([A-Za-z0-9_-]+)$/);
    if (connectorMatch && request.method === "PATCH") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const raw = await readBodyLimited(request, 2048);
      if (raw === null) return respond(json({ error: "Connector update exceeds the 2 KB limit." }, 413));
      let body;
      try { body = JSON.parse(raw || ""); }
      catch { return respond(json({ error: "Connector update must be valid JSON." }, 400)); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.enabled !== "boolean" || Object.keys(body).some(key => key !== "enabled")) {
        return respond(json({ error: "Connector update must contain only a boolean enabled field." }, 400));
      }
      const path = "/bots/" + encodeURIComponent(connectorMatch[1]) + "/connectors/" + encodeURIComponent(connectorMatch[2]);
      const proxied = await proxyMemohRequest(env, stub, namespaceName, path,
        { method: "PATCH", body: { enabled: body.enabled } });
      if (proxied.ok) await recordMemohRestAudit(stub, "PATCH", path, await proxied.clone().json().catch(() => ({})));
      return respond(proxied);
    }
    if (connectorMatch && request.method === "DELETE") {
      if (!perUserAuthConfigured) return respond(json({ error: "Memoh REST access requires per-user authentication." }, 403));
      const path = "/bots/" + encodeURIComponent(connectorMatch[1]) + "/connectors/" + encodeURIComponent(connectorMatch[2]);
      const proxied = await proxyMemohRequest(env, stub, namespaceName, path, { method: "DELETE" });
      if (proxied.ok) await recordMemohRestAudit(stub, "DELETE", path, {});
      return respond(proxied);
    }
    if (url.pathname === "/audit" && request.method === "GET") {
      return respond(await stub.fetch(new Request("https://state/audit")));
    }
    if (url.pathname === "/actions" && request.method === "GET") {
      return respond(await stub.fetch(new Request("https://state/actions")));
    }
    if (url.pathname === "/actions" && request.method === "POST") {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const raw = await readBodyLimited(request, 32_768);
      if (raw === null) return respond(json({ error: "Action proposal exceeds the 32 KB limit." }, 413));
      let body;
      try { body = JSON.parse(raw || ""); }
      catch { return respond(json({ error: "Action proposal must be valid JSON." }, 400)); }
      const allowed = new Set(["tool", "target", "parameters", "scopes", "risk", "expiresAt"]);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some(key => !allowed.has(key))) {
        return respond(json({ error: "Action proposal contains unsupported fields." }, 400));
      }
      const action = {
        id: crypto.randomUUID(),
        userId: namespaceName,
        tool: body.tool,
        target: body.target,
        parameters: body.parameters,
        scopes: body.scopes,
        risk: body.risk,
        expiresAt: body.expiresAt
      };
      const validation = validateActionProposal(action);
      if (!validation.ok) return respond(json({ error: validation.error }, 400));
      return respond(await stub.fetch(new Request("https://state/actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action)
      })));
    }
    const actionApprovalMatch = url.pathname.match(/^\/actions\/([\w-]+)\/approve$/);
    if (actionApprovalMatch && request.method === "POST") {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const raw = await readBodyLimited(request, 1024);
      if (raw === null) return respond(json({ error: "Approval request exceeds the 1 KB limit." }, 413));
      let body;
      try { body = JSON.parse(raw || ""); }
      catch { return respond(json({ error: "Approval request must be valid JSON." }, 400)); }
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).length !== 1 || typeof body.explicitConfirmation !== "boolean") {
        return respond(json({ error: "Approval must contain only an explicitConfirmation boolean." }, 400));
      }
      return respond(await stub.fetch(new Request("https://state/actions/" + actionApprovalMatch[1] + "/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      })));
    }
    const actionCancelMatch = url.pathname.match(/^\/actions\/([\w-]+)\/cancel$/);
    if (actionCancelMatch && request.method === "POST") {
      return respond(await stub.fetch(new Request("https://state/actions/" + actionCancelMatch[1] + "/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      })));
    }
    if (url.pathname === "/heartbeat" && request.method === "GET") {
      return respond(await stub.fetch(new Request("https://state/heartbeat")));
    }
    if (url.pathname === "/tasks" && request.method === "GET") {
      return respond(await stub.fetch(new Request("https://state/tasks")));
    }
    if (url.pathname === "/tasks" && request.method === "POST") {
      const contentType = request.headers.get("content-type") || "";
      if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
        return respond(json({ error: "Content-Type must be application/json." }, 415));
      }
      const idempotencyKey = request.headers.get("idempotency-key");
      if (idempotencyKey !== null && !/^[\x21-\x7E]{1,128}$/.test(idempotencyKey)) {
        return respond(json({ error: "Idempotency-Key must contain 1 to 128 printable ASCII characters without spaces." }, 400));
      }
      const declaredLength = Number(request.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > 16_384) {
        return respond(json({ error: "Request body exceeds the 16 KB limit." }, 413));
      }
      const body = await readBodyLimited(request, 16_384);
      if (body === null) return respond(json({ error: "Request body exceeds the 16 KB limit." }, 413));
      return respond(await stub.fetch(new Request("https://state/tasks", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {})
        },
        body
      })));
    }
    const match = url.pathname.match(/^\/tasks\/([\w-]+)\/(approve|cancel|claim|renew|complete|fail|retry)$/);
    if (match && request.method === "POST") {
      let body;
      if (["renew", "complete", "fail"].includes(match[2])) {
        const contentType = request.headers.get("content-type") || "";
        if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return respond(json({ error: "Content-Type must be application/json." }, 415));
        const declaredLength = Number(request.headers.get("content-length"));
        if (Number.isFinite(declaredLength) && declaredLength > 16_384) return respond(json({ error: "Request body exceeds the 16 KB limit." }, 413));
        body = await readBodyLimited(request, 16_384);
        if (body === null) return respond(json({ error: "Request body exceeds the 16 KB limit." }, 413));
      }
      return respond(await stub.fetch(new Request("https://state/tasks/" + match[1] + "/" + match[2], {
        method: "POST",
        ...(body !== undefined ? { headers: { "content-type": "application/json" }, body } : {})
      })));
    }
    return respond(json({ error: "Not found." }, 404));
  },
  async scheduled(controller, env) {
    const id = env.FREEDOM_STATE.idFromName("primary");
    await env.FREEDOM_STATE.get(id).fetch(new Request("https://state/heartbeat", { method: "POST" }));
  }
};
