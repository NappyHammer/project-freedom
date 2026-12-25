import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");

test("self-improvement panel exposes a one-click candidate request", () => {
  assert.match(html, /id="start-code-candidate"/);
  assert.match(html, /Ask Freedom to build a code candidate/);
  assert.match(app, /querySelector\("#start-code-candidate"\)/);
  assert.match(app, /cloudAgentForm\.requestSubmit\(\)/);
  assert.match(app, /submit_code_patch/);
});

test("candidate refresh prevents overlapping authenticated requests", () => {
  assert.match(app, /let codePatchRefreshInFlight = false/);
  assert.match(app, /if \(!codePatchLoadButton \|\| codePatchRefreshInFlight \|\| !cloudAuthSession\.isCurrent\(authEpoch\)\) return;/);
  assert.match(app, /codePatchRefreshInFlight = true/);
  assert.match(app, /codePatchRefreshInFlight = false/);
});

test("one-click request keeps the candidate inside the documented safety boundary", () => {
  const handler = app.slice(app.indexOf("const startCodeCandidateButton"), app.indexOf("codePatchLoadButton?.addEventListener"));
  assert.match(handler, /inspect_project_file to inspect one relevant allowlisted source file/);
  assert.match(handler, /submit it with submit_code_patch/);
  assert.match(handler, /at most three tool calls/);
  assert.match(handler, /bounded unified Git diff/);
  assert.match(handler, /authentication, credentials, safety enforcement, Worker routing, CI, deployment/);
  assert.match(handler, /cloud coding assistant is unavailable in this build/);
  assert.match(handler, /still processing another request/);
  assert.match(handler, /setCloudAgentStatus/);
});
