/**
 * Project Freedom background-agent foundation.
 * Durable task storage and scheduled heartbeat. No external action is executed
 * until a separately configured executor and approval policy are added.
 */
export class FreedomState {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/heartbeat" && request.method === "POST") {
      const heartbeat = { lastHeartbeat: new Date().toISOString(), runtime: "cloudflare-workers" };
      await this.state.storage.put("heartbeat", heartbeat);
      return json({ ok: true, ...heartbeat });
    }
    if (url.pathname === "/heartbeat" && request.method === "GET") {
      return json((await this.state.storage.get("heartbeat")) || { lastHeartbeat: null });
    }
    if (url.pathname === "/tasks" && request.method === "GET") {
      return json({ tasks: (await this.state.storage.get("tasks")) || [] });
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
      const tasks = (await this.state.storage.get("tasks")) || [];
      const task = {
        id: crypto.randomUUID(),
        title,
        details: body.details || "",
        status: "awaiting_approval",
        createdAt: new Date().toISOString(),
        approvedAt: null,
        completedAt: null
      };
      tasks.unshift(task);
      await this.state.storage.put("tasks", tasks.slice(0, 200));
      return json({ task }, 201);
    }
    const match = url.pathname.match(/^\/tasks\/([\w-]+)\/(approve|cancel)$/);
    if (match && request.method === "POST") {
      const tasks = (await this.state.storage.get("tasks")) || [];
      const task = tasks.find(item => item.id === match[1]);
      if (!task) return json({ error: "Task not found." }, 404);
      const action = match[2];
      if (action === "approve") {
        if (task.status !== "awaiting_approval") return json({ error: "Task is not awaiting approval." }, 409);
        task.status = "approved_waiting_for_executor";
        task.approvedAt = new Date().toISOString();
      } else {
        if (["completed", "cancelled"].includes(task.status)) return json({ error: "Task is already closed." }, 409);
        task.status = "cancelled";
      }
      await this.state.storage.put("tasks", tasks);
      return json({ task });
    }
    return json({ error: "Not found." }, 404);
  }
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "project-freedom-agent", executorConfigured: false });
    }
    if (!env.FREEDOM_API_TOKEN) return json({ error: "Server is not configured: FREEDOM_API_TOKEN is missing." }, 503);
    if (request.headers.get("authorization") !== `Bearer ${env.FREEDOM_API_TOKEN}`) return json({ error: "Unauthorized." }, 401);
    const id = env.FREEDOM_STATE.idFromName("primary");
    const stub = env.FREEDOM_STATE.get(id);
    if (url.pathname === "/heartbeat" && request.method === "GET") {
      return stub.fetch(new Request("https://state/heartbeat"));
    }
    if (url.pathname === "/tasks" && request.method === "GET") return stub.fetch(new Request("https://state/tasks"));
    if (url.pathname === "/tasks" && request.method === "POST") {
      const contentType = request.headers.get("content-type") || "";
      if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
        return json({ error: "Content-Type must be application/json." }, 415);
      }
      const declaredLength = Number(request.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > 16_384) {
        return json({ error: "Request body exceeds the 16 KB limit." }, 413);
      }
      const body = await readBodyLimited(request, 16_384);
      if (body === null) return json({ error: "Request body exceeds the 16 KB limit." }, 413);
      return stub.fetch(new Request("https://state/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body
      }));
    }
    const match = url.pathname.match(/^\/tasks\/([\w-]+)\/(approve|cancel)$/);
    if (match && request.method === "POST") return stub.fetch(new Request(`https://state/tasks/${match[1]}/${match[2]}`, { method: "POST" }));
    return json({ error: "Not found." }, 404);
  },
  async scheduled(controller, env) {
    const id = env.FREEDOM_STATE.idFromName("primary");
    await env.FREEDOM_STATE.get(id).fetch(new Request("https://state/heartbeat", { method: "POST" }));
  }
};
