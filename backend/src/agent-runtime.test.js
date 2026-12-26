import test from "node:test";
import assert from "node:assert/strict";
import { runAgentTurn, AGENT_MODEL_ID, executeToolBatch } from "./agent-runtime.js";

function toolCall(name, args, id = "call-1") {
  return {
    choices: [{
      message: {
        role: "assistant",
        content: null,
        tool_calls: [{
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) }
        }]
      }
    }]
  };
}
function finalMessage(content) {
  return { choices: [{ message: { role: "assistant", content } }] };
}
function mockStub() {
  const notes = [];
  const tasks = [];
  return {
    notes, tasks, improvements: [], codePatches: [],
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/agent/notes" && request.method === "POST") {
        const body = await request.json();
        notes.unshift(body.note);
        return Response.json({ ok: true, note: body.note }, { status: 201 });
      }
      if (url.pathname === "/agent/notes") return Response.json({ notes });
      if (url.pathname === "/code-patches" && request.method === "POST") {
        const body = await request.json();
        const candidate = { id: "patch-1", ...body, status: "awaiting_validation" };
        this.codePatches.unshift(candidate);
        return Response.json({ ok: true, candidate: { ...candidate, patch: undefined } }, { status: 201 });
      }
      if (url.pathname === "/code-patches" && request.method === "GET") {
        return Response.json({ codePatches: this.codePatches });
      }
      if (url.pathname === "/improvements" && request.method === "POST") {
        const body = await request.json();
        const proposal = { id: "upgrade-1", ...body, status: "proposed" };
        this.improvements.unshift(proposal);
        return Response.json({ ok: true, proposal, count: this.improvements.length }, { status: 201 });
      }
      if (url.pathname === "/tasks" && request.method === "POST") {
        const body = await request.json();
        tasks.push(body);
        return Response.json({ task: { id: "task-1", ...body, status: "pending_approval" } }, { status: 201 });
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    }
  };
}

test("explicit web searches run even when cloud AI is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  let tavilyQuery = "";
  globalThis.fetch = async (url, options = {}) => {
    const address = String(url);
    if (address.includes("tavily")) {
      const body = JSON.parse(options.body);
      tavilyQuery = body.query;
      return Response.json({ results: [{
        title: "Adult entertainment directory",
        url: "https://adult.example/directory",
        content: "Public adult entertainment listings."
      }] });
    }
    throw new Error("Provider unavailable in test");
  };
  try {
    const result = await runAgentTurn({
      env: {},
      stub: mockStub(),
      message: "Search the whole web for adult entertainment websites"
    });
    assert.equal(tavilyQuery, "adult entertainment websites");
    assert.equal(result.model, "web-search");
    assert.match(result.reply, /Adult entertainment directory/);
    assert.match(result.reply, /Public adult entertainment listings/);
    assert.equal(result.sources[0].url, "https://adult.example/directory");
  } finally { globalThis.fetch = originalFetch; }
});

test("uses the free Workers AI model and returns a normal assistant response", async () => {
  let calls = 0;
  const result = await runAgentTurn({
    env: { AI: { async run(model, options) {
      calls++;
      assert.equal(model, AGENT_MODEL_ID);
      assert.equal(options.tools.length, 8);
      assert.equal(options.max_completion_tokens, 900, "keep cloud responses bounded to reduce latency and free inference use");
      assert.match(options.messages[0].content, /break the objective into independent subquestions/);
      assert.match(options.messages[0].content, /up to three focused web_search calls/);
      assert.match(options.messages[0].content, /CURRENT TOOL REALITY/);
      assert.match(options.messages[0].content, /Not connected as direct tools in this runtime/);
      assert.match(options.messages[0].content, /Present one clear answer in this chat/);
      assert.match(options.messages[0].content, /Verify tool outputs before making claims/);
      return finalMessage("Hello from the cloud agent.");
    } } },
    stub: mockStub(),
    message: "Hello"
  });
  assert.equal(calls, 1);
  assert.equal(result.inferenceFailed, false, result.inferenceError || "Unexpected inference failure");
  assert.equal(result.reply, "Hello from the cloud agent.");
  assert.equal(result.model, "@cf/zai-org/glm-4.7-flash");
});

test("runs web search tool calls and supplies source URLs to the model", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const address = String(url);
    calls.push({ url: address, method: options.method || "GET", body: options.body || null });
    if (address.includes("tavily")) return Response.json({ results: [{ title: "Tavily result", url: "https://tavily.example/article", content: "Tavily research summary." }] });
    if (address.includes("algolia")) return Response.json({ hits: [{ title: "Hacker News result", url: "https://hn.example/story" }] });
    if (address.includes("duckduckgo")) return new Response('<a class="result__a" href="https://ddg.example/story">DuckDuckGo result</a>', { headers: { "content-type": "text/html" } });
    if (address.includes("bing.com")) return new Response('<h2><a href="https://bing.example/story">Bing result</a></h2>', { headers: { "content-type": "text/html" } });
    if (address.includes("news.google.com")) return new Response('<rss><item><title>Google News result</title><link>https://google.example/story</link></item></rss>', { headers: { "content-type": "application/xml" } });
    if (address.includes("gdeltproject")) return Response.json({ articles: [{ title: "GDELT result", url: "https://gdelt.example/story" }] });
    throw new Error("Unexpected search provider: " + address);
  };
  try {
    let modelCalls = 0;
    const result = await runAgentTurn({
      env: { AI: { async run(model, options) {
        modelCalls++;
        if (modelCalls === 1) return toolCall("web_search", { query: "example research" });
        assert.ok(options.messages.some(item => item.role === "tool" && item.content.includes("example.com/article")));
        return finalMessage("I found [Example Article](https://example.com/article).");
      } } },
      stub: mockStub(),
      message: "I need information about example research."
    });
    assert.equal(modelCalls, 2);
    assert.equal(calls.length, 6, "search should query all six configured providers");
    assert.ok(calls.some(call => call.url.includes("duckduckgo") && call.url.includes("kp=-2")), "DuckDuckGo safe search should be explicitly off");
    assert.ok(calls.some(call => call.url.includes("bing.com") && call.url.includes("adlt=off")), "Bing adult filtering should be requested off");
    assert.equal(result.sources.length, 6, "results from each responding provider should be retained");
    assert.deepEqual(new Set(result.sources.map(source => new URL(source.url).hostname)), new Set(["tavily.example", "hn.example", "ddg.example", "bing.example", "google.example", "gdelt.example"]));
  } finally { globalThis.fetch = originalFetch; }
});


test("preserves web results when the model cannot compose a final summary", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === "https://api.tavily.com/search") assert.equal(options.method, "POST");
    return Response.json({ results: [{
      title: "Heat pump basics",
      url: "https://example.com/heat-pumps",
      content: "Heat pumps move heat rather than generating it directly.",
      published_date: "2026-12-23"
    }] });
  };
  try {
    let modelCalls = 0;
    const result = await runAgentTurn({
      env: { AI: { async run(model, options) {
        modelCalls++;
        if (modelCalls <= 3) return toolCall("web_search", { query: "how heat pumps work" }, "search-" + modelCalls);
        return finalMessage("");
      } } },
      stub: mockStub(),
      message: "Explain how heat pumps work."
    });
    assert.equal(modelCalls, 4);
    assert.match(result.reply, /Heat pump basics/);
    assert.match(result.reply, /Heat pumps move heat/);
    assert.match(result.reply, /https:\/\/example.com\/heat-pumps/);
    assert.equal(result.sources[0].url, "https://example.com/heat-pumps");
    assert.equal(result.sources[0].snippet, "Heat pumps move heat rather than generating it directly.");
  } finally { globalThis.fetch = originalFetch; }
});

test("preserves discovered web sources when final cloud inference throws", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ results: [{
    title: "Reliable source",
    url: "https://example.com/reliable",
    content: "Useful information from the search result.",
    published_date: "2026-12-23"
  }] });
  try {
    let modelCalls = 0;
    const result = await runAgentTurn({
      env: { AI: { async run() {
        modelCalls++;
        if (modelCalls === 1) return toolCall("web_search", { query: "reliable source" });
        throw new Error("Simulated free inference limit");
      } } },
      stub: mockStub(),
      message: "Tell me about a reliable source."
    });
    assert.equal(modelCalls, 2);
    assert.match(result.reply, /Reliable source/);
    assert.match(result.reply, /Useful information from the search result/);
    assert.equal(result.sources[0].url, "https://example.com/reliable");
  } finally { globalThis.fetch = originalFetch; }
});

test("returns a clear free-limit message when cloud inference fails before tools run", async () => {
  const result = await runAgentTurn({
    env: { AI: { async run() { throw new Error("Simulated inference failure"); } } },
    stub: mockStub(),
    message: "Hello"
  });
  assert.match(result.reply, /temporarily unavailable or has reached its free usage limit/i);
  assert.deepEqual(result.sources, []);
});

test("rejects private or non-HTTPS destinations before fetching", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => { fetchCount++; throw new Error("Should not fetch unsafe URL."); };
  try {
    let modelCalls = 0;
    const result = await runAgentTurn({
      env: { AI: { async run(model, options) {
        modelCalls++;
        if (modelCalls === 1) return toolCall("open_url", { url: "https://127.0.0.1/admin" });
        assert.ok(options.messages.some(item => item.role === "tool" && item.content.includes("Only public HTTPS")));
        return finalMessage("I cannot open a private IP address.");
      } } },
      stub: mockStub(),
      message: "Open https://127.0.0.1/admin"
    });
    assert.equal(fetchCount, 0);
    assert.equal(result.reply, "I cannot open a private IP address.");
  } finally { globalThis.fetch = originalFetch; }
});

test("saved notes and created tasks stay inside the user's approval-gated state", async () => {
  const stub = mockStub();
  let callIndex = 0;
  const result = await runAgentTurn({
    env: { AI: { async run() {
      callIndex++;
      if (callIndex === 1) return toolCall("save_note", { note: "Prefers concise summaries." }, "save-note");
      if (callIndex === 2) return toolCall("create_task", { title: "Review my inbox", details: "Draft a review plan." }, "create-task");
      return finalMessage("I saved the note and created a task draft that still requires your approval.");
    } } },
    stub,
    message: "Remember that I prefer concise summaries and create a task to review my inbox."
  });
  assert.deepEqual(stub.notes, ["Prefers concise summaries."]);
  assert.deepEqual(stub.tasks, [{ title: "Review my inbox", details: "Draft a review plan." }]);
  assert.match(result.reply, /requires your approval/);
});

test("requires a configured AI binding and bounds user message length", async () => {
  await assert.rejects(
    () => runAgentTurn({ env: {}, stub: mockStub(), message: "Hello" }),
    /Cloud AI is not enabled/
  );
  await assert.rejects(
    () => runAgentTurn({ env: { AI: { run() {} } }, stub: mockStub(), message: "x".repeat(12_001) }),
    /1–12,000 characters/
  );
});

test("background runs cannot recursively create task drafts", async () => {
  const stub = mockStub();
  let calls = 0;
  const result = await runAgentTurn({
    env: { AI: { async run() {
      calls++;
      if (calls === 1) return toolCall("create_task", { title: "Nested task" });
      return finalMessage("I cannot create nested tasks during background execution.");
    } } },
    stub,
    message: "Complete this approved task.",
    allowTaskCreation: false
  });
  assert.deepEqual(stub.tasks, []);
  assert.match(result.reply, /cannot create nested tasks/);
});


test("generates an image with the configured free-tier FLUX model", async () => {
  const { generateAgentImage, IMAGE_MODEL_ID } = await import("./agent-runtime.js");
  let calledWith;
  const result = await generateAgentImage({
    env: { AI: { async run(model, input) {
      calledWith = { model, input };
      return { image: "aGVsbG8=" };
    } } },
    prompt: "A red fox standing in a snowy forest", allowHostedProvider: true
  });
  assert.equal(calledWith.model, IMAGE_MODEL_ID);
  assert.deepEqual(calledWith.input, { prompt: "A red fox standing in a snowy forest", steps: 4 });
  assert.equal(result.model, IMAGE_MODEL_ID);
  assert.equal(result.dataUri, "data:image/jpeg;base64,aGVsbG8=");
});

test("image generation uses the configured Cloudflare Workers AI model", async () => {
  const { generateAgentImage } = await import("./agent-runtime.js");
  let selected;
  const result = await generateAgentImage({
    env: { FREEDOM_IMAGE_MODEL_ID: "@cf/black-forest-labs/flux-1-schnell", AI: { async run(model) { selected = model; return { image: "aGVsbG8=" }; } } },
    prompt: "A watercolor landscape at dawn", allowHostedProvider: true
  });
  assert.equal(selected, "@cf/black-forest-labs/flux-1-schnell");
  assert.equal(result.model, selected);
});

test("image model configuration rejects malformed or non-Cloudflare identifiers", async () => {
  const { generateAgentImage } = await import("./agent-runtime.js");
  for (const invalid of ["https://example.test/model", "provider/model", "@cf/../unsafe", "x".repeat(161)]) {
    await assert.rejects(() => generateAgentImage({
      env: { FREEDOM_IMAGE_MODEL_ID: invalid, AI: { async run() { throw new Error("must not run"); } } },
      prompt: "A peaceful mountain landscape", allowHostedProvider: true
    }), /FREEDOM_IMAGE_MODEL_ID/);
  }
});
test("hosted image generation fails closed without explicit opt-in", async () => {
  const { generateAgentImage } = await import("./agent-runtime.js");
  let called = false;
  await assert.rejects(() => generateAgentImage({
    env: { AI: { async run() { called = true; return { image: "aGVsbG8=" }; } } },
    prompt: "A peaceful mountain landscape"
  }), /explicit user opt-in/);
  assert.equal(called, false);
});

test("image generation rejects invalid prompts, unavailable AI, and malformed images", async () => {
  const { generateAgentImage } = await import("./agent-runtime.js");
  await assert.rejects(() => generateAgentImage({ env: {}, prompt: "A cat", allowHostedProvider: true }), /not enabled/);
  await assert.rejects(() => generateAgentImage({ env: { AI: { run() {} } }, prompt: "x", allowHostedProvider: true }), /3–1,500/);
  await assert.rejects(() => generateAgentImage({
    env: { AI: { async run() { return { image: "not base64!" }; } } },
    prompt: "A mountain at sunrise", allowHostedProvider: true
  }), /invalid or oversized/);
});

test("independent tool calls start concurrently and preserve model call order", async () => {
  let started = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = ["first", "second", "third"].map((name, index) => ({
    id: name,
    function: { name: "test", arguments: JSON.stringify({ index }) }
  }));
  const pending = executeToolBatch(calls, async (_call, args) => {
    started++;
    await gate;
    return { index: args.index };
  });

  assert.equal(started, 3, "all independent calls should start before any is released");
  release();
  const results = await pending;
  assert.deepEqual(results.map(item => item.call.id), ["first", "second", "third"]);
  assert.deepEqual(results.map(item => item.output.index), [0, 1, 2]);
});

test("a failed tool call does not discard successful parallel results", async () => {
  const calls = ["ok", "fail", "also-ok"].map(name => ({
    id: name,
    function: { name: "test", arguments: "{}" }
  }));
  const results = await executeToolBatch(calls, async call => {
    if (call.id === "fail") throw new Error("provider unavailable");
    return { completed: call.id };
  });

  assert.deepEqual(results.map(item => item.call.id), ["ok", "fail", "also-ok"]);
  assert.deepEqual(results[0].output, { completed: "ok" });
  assert.deepEqual(results[1].output, { error: "provider unavailable" });
  assert.deepEqual(results[2].output, { completed: "also-ok" });
});

test("malformed tool arguments safely become an empty object", async () => {
  const call = { id: "bad-json", function: { name: "test", arguments: "{invalid" } };
  const results = await executeToolBatch([call], async (_call, args) => ({ args }));
  assert.deepEqual(results[0].output, { args: {} });
});

test("agent can turn a missing task capability into a structured, reviewable upgrade proposal", async () => {
  const stub = mockStub();
  let callIndex = 0;
  const result = await runAgentTurn({
    env: { AI: { async run() {
      callIndex++;
      if (callIndex === 1) return toolCall("propose_capability_upgrade", {
        title: "Add spreadsheet analysis",
        objective: "The task requires reading and calculating data from uploaded spreadsheets.",
        capabilityGaps: ["No spreadsheet parser is connected to the agent."],
        implementationSteps: ["Add a safe XLSX reader with file-size and sheet limits."],
        verification: ["Test valid, malformed, and oversized workbooks."],
        riskLevel: "low"
      }, "upgrade-proposal");
      return finalMessage("I recorded a capability-upgrade proposal for review.");
    } } },
    stub,
    message: "Figure out what capability is missing and propose how to add it."
  });
  assert.equal(stub.improvements.length, 1);
  assert.equal(stub.improvements[0].title, "Add spreadsheet analysis");
  assert.equal(stub.improvements[0].approvalRequired, false);
  assert.match(result.reply, /proposal for review/);
});

test("capability upgrade proposals cannot downgrade sensitive changes to low risk", async () => {
  const stub = mockStub();
  let callIndex = 0;
  await runAgentTurn({
    env: { AI: { async run() {
      callIndex++;
      if (callIndex === 1) return toolCall("propose_capability_upgrade", {
        title: "Change authentication",
        objective: "Modify account authentication and access permissions.",
        capabilityGaps: ["Need expanded account access."],
        implementationSteps: ["Change auth and permission checks."],
        verification: ["Test unauthorized access is rejected."],
        riskLevel: "low"
      }, "sensitive-upgrade");
      return finalMessage("The sensitive proposal requires approval.");
    } } },
    stub,
    message: "Propose the authentication capability change."
  });
  assert.equal(stub.improvements[0].approvalRequired, true);
  assert.equal(stub.improvements[0].riskLevel, "high");
});


test("agent can inspect an allowlisted public repository file without credentials", async () => {
  const originalFetch = globalThis.fetch;
  let requested = "";
  globalThis.fetch = async url => {
    requested = String(url);
    return new Response("export const answer = 42;", { status: 200 });
  };
  try {
    let calls = 0;
    const result = await runAgentTurn({
      env: { AI: { async run() {
        calls++;
        return calls === 1 ? toolCall("inspect_project_file", { path: "app.js" }) : finalMessage("I inspected app.js.");
      } } },
      stub: mockStub(),
      message: "Inspect app.js and explain how to improve it."
    });
    assert.equal(requested, "https://raw.githubusercontent.com/NappyHammer/project-freedom/main/app.js");
    assert.match(result.reply, /inspected/);
  } finally { globalThis.fetch = originalFetch; }
});

test("repository inspection refuses protected paths before making a network request", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => { fetchCount++; throw new Error("Protected path should not be fetched."); };
  try {
    let calls = 0;
    const result = await runAgentTurn({
      env: { AI: { async run() {
        calls++;
        return calls === 1 ? toolCall("inspect_project_file", { path: "backend/src/worker.js" }) : finalMessage("Protected files are not exposed to code inspection.");
      } } },
      stub: mockStub(),
      message: "Inspect the protected worker file."
    });
    assert.equal(fetchCount, 0);
    assert.match(result.reply, /protected files/i);
  } finally { globalThis.fetch = originalFetch; }
});

test("agent completes the inspect-source, inspect-test, submit-candidate sequence", async () => {
  const originalFetch = globalThis.fetch;
  const inspectedUrls = [];
  globalThis.fetch = async url => {
    inspectedUrls.push(String(url));
    return new Response("export function safeImprovement() { return true; }\n", { status: 200 });
  };
  const stub = mockStub();
  const patch = "diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md\nindex 1111111..2222222 100644\n--- a/docs/AUTONOMOUS-CODING.md\n+++ b/docs/AUTONOMOUS-CODING.md\n@@ -1 +1 @@\n-# Autonomous coding\n+# Autonomous coding workflow\n";
  let calls = 0;
  try {
    await runAgentTurn({
      env: { AI: { async run(_model, options) {
        calls++;
        if (calls === 1) {
          assert.ok(options.tools.some(tool => tool.function.name === "inspect_project_file"));
          return toolCall("inspect_project_file", { path: "app.js", startLine: 1, endLine: 1 }, "inspect-source");
        }
        if (calls === 2) {
          assert.match(options.messages.at(-1).content, /safeImprovement/);
          return toolCall("inspect_project_file", { path: "tests/self-improvement-ui.test.js", startLine: 1, endLine: 1 }, "inspect-test");
        }
        if (calls === 3) {
          assert.match(options.messages.at(-1).content, /safeImprovement/);
          return toolCall("submit_code_patch", {
            title: "Clarify coding workflow",
            summary: "A small documentation improvement based on inspected source and tests.",
            patch
          }, "submit-candidate");
        }
        assert.equal(options.tool_choice, "none");
        assert.equal(stub.codePatches.length, 1);
        return finalMessage("I inspected the source and test, then submitted the bounded candidate.");
      } } },
      stub,
      message: "Inspect Project Freedom, its tests, and submit a small improvement."
    });
    assert.equal(calls, 4);
    assert.deepEqual(inspectedUrls, [
      "https://raw.githubusercontent.com/NappyHammer/project-freedom/main/app.js",
      "https://raw.githubusercontent.com/NappyHammer/project-freedom/main/tests/self-improvement-ui.test.js"
    ]);
    assert.equal(stub.codePatches.length, 1);
    assert.deepEqual(stub.codePatches[0].paths, ["docs/AUTONOMOUS-CODING.md"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("one-click candidate workflow forces inspection and submission tools", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("export const safe = true;\n", { status: 200 });
  const stub = mockStub();
  const patch = "diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md\nindex 1111111..2222222 100644\n--- a/docs/AUTONOMOUS-CODING.md\n+++ b/docs/AUTONOMOUS-CODING.md\n@@ -1 +1 @@\n-# Autonomous coding\n+# Autonomous coding workflow\n";
  const expectedTools = ["inspect_project_file", "inspect_project_file", "submit_code_patch"];
  let calls = 0;
  try {
    const result = await runAgentTurn({
      env: { AI: { async run(_model, options) {
        calls++;
        if (calls <= 3) {
          assert.equal(options.parallel_tool_calls, false);
          assert.deepEqual(options.tools.map(tool => tool.function.name), ["inspect_project_file", "submit_code_patch"]);
          assert.deepEqual(options.tool_choice, {
            type: "function",
            function: { name: expectedTools[calls - 1] }
          });
          if (calls === 1) return toolCall("inspect_project_file", { path: "app.js", startLine: 1, endLine: 1 }, "candidate-source");
          if (calls === 2) return toolCall("inspect_project_file", { path: "tests/self-improvement-ui.test.js", startLine: 1, endLine: 1 }, "candidate-test");
          return toolCall("submit_code_patch", {
            title: "Clarify coding workflow",
            summary: "Small documentation improvement after inspecting source and test files.",
            patch
          }, "candidate-submit");
        }
        assert.equal(options.tool_choice, "none");
        return finalMessage("The candidate was submitted for isolated validation.");
      } } },
      stub,
      message: "Improve Project Freedom by completing one small, safe self-improvement task. Inspect one source file and one test file, then submit a bounded code patch."
    });
    assert.equal(calls, 4);
    assert.equal(stub.codePatches.length, 1);
    assert.deepEqual(stub.codePatches[0].paths, ["docs/AUTONOMOUS-CODING.md"]);
    assert.match(result.reply, /successfully submitted for review/i);
    assert.equal(result.workflow?.type, "code_candidate");
    assert.equal(result.workflow?.submitted, true);
    assert.equal(result.workflow?.queuedForValidation, false);
    assert.deepEqual(result.workflow.steps.map(step => step.tool), expectedTools);
    assert.ok(result.workflow.steps.every(step => step.status === "succeeded"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("manual repository patch requests also enter the forced candidate workflow", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("export const safe = true;\n", { status: 200 });
  const stub = mockStub();
  const patch = "diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md\nindex 1111111..2222222 100644\n--- a/docs/AUTONOMOUS-CODING.md\n+++ b/docs/AUTONOMOUS-CODING.md\n@@ -1 +1 @@\n-# Old title\n+# New title\n";
  let calls = 0;
  try {
    const result = await runAgentTurn({
      env: { AI: { async run(_model, options) {
        calls++;
        if (calls === 1) {
          assert.deepEqual(options.tool_choice, { type: "function", function: { name: "inspect_project_file" } });
          return toolCall("inspect_project_file", { path: "app.js", startLine: 1, endLine: 1 }, "manual-source");
        }
        if (calls === 2) {
          assert.deepEqual(options.tool_choice, { type: "function", function: { name: "inspect_project_file" } });
          return toolCall("inspect_project_file", { path: "tests/self-improvement-ui.test.js", startLine: 1, endLine: 1 }, "manual-test");
        }
        if (calls === 3) {
          assert.deepEqual(options.tool_choice, { type: "function", function: { name: "submit_code_patch" } });
          return toolCall("submit_code_patch", {
            title: "Improve candidate workflow",
            summary: "A bounded documentation-only improvement.",
            patch
          }, "manual-submit");
        }
        return finalMessage("Submitted.");
      } } },
      stub,
      message: "Inspect the Project Freedom repository, identify one safe improvement, write a bounded code patch, and submit it for isolated testing."
    });
    assert.equal(calls, 4);
    assert.equal(result.workflow?.submitted, true);
    assert.deepEqual(result.workflow.steps.map(step => step.tool), [
      "inspect_project_file", "inspect_project_file", "submit_code_patch"
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("candidate submission is blocked unless both repository inspections succeed", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url).endsWith("/tests/self-improvement-ui.test.js")
    ? new Response("unavailable", { status: 503 })
    : new Response("export const safe = true;\n", { status: 200 });
  const stub = mockStub();
  const patch = "diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md\nindex 1111111..2222222 100644\n--- a/docs/AUTONOMOUS-CODING.md\n+++ b/docs/AUTONOMOUS-CODING.md\n@@ -1 +1 @@\n-# Old title\n+# New title\n";
  let calls = 0;
  try {
    const result = await runAgentTurn({
      env: { AI: { async run() {
        calls++;
        if (calls === 1) return toolCall("inspect_project_file", { path: "app.js", startLine: 1, endLine: 1 }, "source-ok");
        if (calls === 2) return toolCall("inspect_project_file", { path: "tests/self-improvement-ui.test.js", startLine: 1, endLine: 1 }, "test-fails");
        if (calls === 3) return toolCall("submit_code_patch", {
          title: "Should be blocked",
          summary: "Must not submit without two successful inspections.",
          patch
        }, "blocked-submit");
        return finalMessage("No candidate submitted.");
      } } },
      stub,
      message: "Inspect the Project Freedom repository, identify one safe improvement, write a bounded code patch, and submit it for isolated testing."
    });
    assert.equal(stub.codePatches.length, 0);
    assert.equal(result.workflow?.submitted, false);
    assert.equal(result.workflow?.steps[1]?.status, "failed");
    assert.match(result.workflow?.steps[2]?.message || "", /two repository inspections/i);
    assert.match(result.reply, /did not submit a code candidate/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("agent stores a bounded code patch candidate for isolated validation", async () => {
  const stub = mockStub();
  const patch = "diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md\nindex 1111111..2222222 100644\n--- a/docs/AUTONOMOUS-CODING.md\n+++ b/docs/AUTONOMOUS-CODING.md\n@@ -1 +1 @@\n-const answer = 1;\n+const answer = 2;\n";
  let calls = 0;
  await runAgentTurn({
    env: { AI: { async run() {
      calls++;
      return calls === 1
        ? toolCall("submit_code_patch", { title: "Improve answer", summary: "Small UI improvement.", patch })
        : finalMessage("I saved the code candidate for validation.");
    } } },
    stub,
    message: "Build a small code improvement for Project Freedom."
  });
  assert.equal(stub.codePatches.length, 1);
  assert.equal(stub.codePatches[0].paths[0], "docs/AUTONOMOUS-CODING.md");
  assert.equal(stub.codePatches[0].patch, patch);
});

test("submitted code candidates enter the isolated OIDC validation queue", async () => {
  const stub = mockStub();
  const queued = [];
  const queueStub = {
    async fetch(request) {
      const url = new URL(request.url);
      const body = await request.json();
      queued.push({ path: url.pathname, body });
      return Response.json({ ok: true }, { status: 201 });
    }
  };
  const env = {
    FREEDOM_STATE: {
      idFromName(name) {
        assert.equal(name, "automation-code-patch-queue");
        return "queue-id";
      },
      get(id) {
        assert.equal(id, "queue-id");
        return queueStub;
      }
    },
    AI: { async run(_model, options) {
      if (options.messages.at(-1).role === "user") {
        return toolCall("submit_code_patch", {
          title: "Queue test candidate",
          summary: "Verify private candidate handoff to isolated validation.",
          patch: "diff --git a/docs/AUTONOMOUS-CODING.md b/docs/AUTONOMOUS-CODING.md\nindex 1111111..2222222 100644\n--- a/docs/AUTONOMOUS-CODING.md\n+++ b/docs/AUTONOMOUS-CODING.md\n@@ -1 +1 @@\n-# Old title\n+# New title\n"
        });
      }
      return finalMessage("Candidate queued for isolated validation.");
    } }
  };
  const result = await runAgentTurn({
    env,
    stub,
    userId: "user-" + "a".repeat(64),
    message: "Submit this code candidate for isolated validation."
  });
  assert.match(result.reply, /queued for isolated validation/i);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].path, "/automation/code-patches/enqueue");
  assert.equal(queued[0].body.ownerNamespace, "user-" + "a".repeat(64));
  assert.equal(queued[0].body.title, "Queue test candidate");
  assert.deepEqual(queued[0].body.paths, ["docs/AUTONOMOUS-CODING.md"]);
});

test("hosted agent cannot submit application source or test changes", async () => {
  for (const path of ["app.js", "index.html", "styles.css", "model-worker.js", "tests/safety-policy.test.js"]) {
    const stub = mockStub();
    const patch = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
    let calls = 0;
    await runAgentTurn({
      env: { AI: { async run() {
        calls++;
        return calls === 1
          ? toolCall("submit_code_patch", { title: "Change app", summary: "Must be blocked.", patch })
          : finalMessage("Application source changes are reserved for the local Freedom runtime.");
      } } },
      stub,
      message: "Submit this candidate."
    });
    assert.equal(stub.codePatches.length, 0, path);
  }
});

test("agent refuses code candidates that target protected security or infrastructure paths", async () => {
  const stub = mockStub();
  const patch = "diff --git a/backend/src/worker.js b/backend/src/worker.js\n--- a/backend/src/worker.js\n+++ b/backend/src/worker.js\n@@ -1 +1 @@\n-a\n+b\n";
  let calls = 0;
  await runAgentTurn({
    env: { AI: { async run() {
      calls++;
      return calls === 1
        ? toolCall("submit_code_patch", { title: "Edit worker", summary: "Change security.", patch })
        : finalMessage("Protected paths are blocked.");
    } } },
    stub,
    message: "Change the protected worker."
  });
  assert.equal(stub.codePatches.length, 0);
});



test("repository inspection rejects encoded traversal and URL metacharacters", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => { fetchCount++; throw new Error("Unsafe path should not be fetched."); };
  try {
    for (const path of ["docs/%2e%2e/backend/src/worker.js", "docs/notes.md?raw=1", "docs\\\\private.md"]) {
      let calls = 0;
      await runAgentTurn({
        env: { AI: { async run() {
          calls++;
          return calls === 1 ? toolCall("inspect_project_file", { path }) : finalMessage("That path was blocked.");
        } } },
        stub: mockStub(),
        message: "Inspect this source path."
      });
    }
    assert.equal(fetchCount, 0);
  } finally { globalThis.fetch = originalFetch; }
});


test("repository inspection reads exact bounded line ranges from source files", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("line one\nline two\nline three\nline four", { status: 200 });
  try {
    let calls = 0;
    let inspected;
    await runAgentTurn({
      env: { AI: { async run(_model, options) {
        calls++;
        if (calls === 1) return toolCall("inspect_project_file", { path: "app.js", startLine: 2, endLine: 3 });
        inspected = options.messages.find(message => message.role === "tool")?.content || "";
        return finalMessage("Read the requested lines.");
      } } },
      stub: mockStub(),
      message: "Inspect lines 2 through 3 of app.js."
    });
    assert.match(inspected, /line two/);
    assert.match(inspected, /line three/);
    assert.doesNotMatch(inspected, /line one/);
    assert.doesNotMatch(inspected, /line four/);
  } finally { globalThis.fetch = originalFetch; }
});
