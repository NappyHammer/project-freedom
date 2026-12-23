import test from "node:test";
import assert from "node:assert/strict";
import { buildCapabilityAudit } from "../scripts/capability-audit.js";

test("capability audit detects implemented foundations without overclaiming autonomy", () => {
  const audit = buildCapabilityAudit({
    "index.html": '<form id="unified-form"></form>',
    "app.js": 'const unified = "unified-form"; const comfy = "comfy-image"; const video = true;',
    "backend/src/agent-runtime.js": 'async function webSearch() {} Promise.allSettled(providers.map(runProvider)); function generateAgentImage() {}',
    "backend/src/worker.js": "approvedPayloadDigest",
    ".github/workflows/self-improvement-patch.yml": "git apply --check workflow_dispatch",
    "scripts/validate-self-improvement-patch.js": "const ALLOWED_EXACT = new Set([]); // Protected project configuration"
  });
  const status = Object.fromEntries(audit.rows.map(row => [row.area, row.status]));
  assert.equal(status["Unified assistant"], "foundation present");
  assert.equal(status["Web research"], "multi-provider foundation present");
  assert.equal(status["Isolated self-improvement"], "isolated patch validation present");
  assert.equal(status["Autonomous model-to-code loop"], "manual handoff; automation gap remains");
  assert.equal(status["Approval and security controls"], "protected foundation present");
  assert.equal(status["Independent model council"], "not integrated");
});

test("capability audit does not claim missing components exist", () => {
  const audit = buildCapabilityAudit({});
  assert.ok(audit.rows.every(row => row.status === "missing" || row.status === "partial or missing" ||
    row.status === "manual handoff; automation gap remains" || row.status === "requires verification" ||
    row.status === "not integrated" || row.status === "requires review"));
  assert.match(audit.markdown, /not an end-to-end runtime certification/);
  assert.match(audit.markdown, /real video generation/);
});
