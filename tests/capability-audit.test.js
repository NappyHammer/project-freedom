import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildCapabilityAudit } from "../scripts/capability-audit.js";

const registry = JSON.parse(fs.readFileSync(new URL("../capabilities.json", import.meta.url), "utf8"));

test("capability audit is generated from the canonical registry", () => {
  const audit = buildCapabilityAudit(registry);
  assert.equal(audit.rows.length, registry.capabilities.length);
  assert.equal(audit.counts.planned, registry.capabilities.filter(item => item.status === "planned").length);
  assert.equal(audit.counts.limited, registry.capabilities.filter(item => item.status === "limited").length);
  assert.ok(audit.gaps.some(item => item.id === "autonomous-code-generation"));
  assert.ok(audit.gaps.some(item => item.id === "scene-video"));
  assert.match(audit.markdown, /not end-to-end certification/i);
});

test("audit does not silently omit planned capabilities or claim they are implemented", () => {
  const audit = buildCapabilityAudit(registry);
  const codeGeneration = audit.rows.find(item => item.id === "autonomous-code-generation");
  assert.equal(codeGeneration.status, "planned");
  assert.equal(codeGeneration.providers.length, 0);
  assert.match(audit.markdown, /Autonomous model-to-code improvement loop/);
  assert.match(audit.markdown, /planned/);
});

test("audit rejects an invalid registry instead of producing a misleading report", () => {
  assert.throws(() => buildCapabilityAudit({ schemaVersion: 1, capabilities: [{ id: "bad", status: "unknown" }] }), /Unknown capability status/);
  assert.throws(() => buildCapabilityAudit({}), /valid Project Freedom capability registry/);
});
