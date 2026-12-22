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
      return Response.json({ ok: true, ...heartbeat });
    }
    if (url.pathname === "/heartbeat" && request.method === "GET") {
      return Response.json((await this.state.storage.get("heartbeat")) || { lastHeartbeat: null });
    }
    if (url.pathname === "/tasks" && request.method === "GET") {
      return Response.json({ tasks: (await this.state.storage.get("tasks")) || [] });
    }
    if (url.pathname === "/tasks" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
      if (!title) return Response.json({ error: "A task title is required." }, { status: 400 });
      const tasks = (await this.state.storage.get("tasks")) || [];
      const task = {
        id: crypto.randomUUID(),
        title,
        details: typeof body.details === "string" ? body.details.slice(0, 5000) : "",
        status: "awaiting_approval",
        createdAt: new Date().toISOString(),
        approvedAt: null,
        completedAt: null
      };
      tasks.unshift(task);
      await this.state.storage.put("tasks", tasks.slice(0, 200));
      return Response.json({ task }, { status: 201 });
    }
    const match = url.pathname.match(/^\/tasks\/([\w-]+)\/(approve|cancel)$/);
    if (match && request.method === "POST") {
      const tasks = (await this.state.storage.get("tasks")) || [];
      const task = tasks.find(item => item.id === match[1]);
      if (!task) return Response.json({ error: "Task not found." }, { status: 404 });
      const action = match[2];
      if (action === "approve") {
        if (task.status !== "awaiting_approval") return Response.json({ error: "Task is not awaiting approval." }, { status: 409 });
        task.status = "approved_waiting_for_executor";
        task.approvedAt = new Date().toISOString();
      } else {
        if (["completed", "cancelled"].includes(task.status)) return Response.json({ error: "Task is already closed." }, { status: 409 });
        task.status = "cancelled";
      }
      await this.state.storage.put("tasks", tasks);
      return Response.json({ task });
    }
    return Response.json({ error: "Not found." }, { status: 404 });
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
    if (url.pathname === "/heartbeat") {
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
