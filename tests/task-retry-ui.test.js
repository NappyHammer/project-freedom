import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const app = await fs.readFile(new URL("../app.js", import.meta.url), "utf8");
const taskUI = app.slice(app.indexOf("function renderFreedomTasks("), app.indexOf("async function runFreedomTask("));

test("preserves manual retry for failed approved tasks", () => {
  assert.match(taskUI, /task\.status === "failed"/);
  assert.match(taskUI, /task\.status === "approved_waiting_for_executor" && Boolean\(task\.lastError\)/);
  assert.match(taskUI, /freedomWorkerRequest\("\/tasks\/" \+ encodeURIComponent\(task\.id\) \+ "\/retry"/);
});

test("does not offer local execution before an automatic retry deadline", () => {
  assert.match(taskUI, /const retryNotReady = task\.status === "approved_waiting_for_executor"/);
  assert.match(taskUI, /Date\.parse\(task\.retryAt\) > Date\.now\(\)/);
  assert.match(taskUI, /task\.status === "approved_waiting_for_executor" && !retryNotReady/);
});
