import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const registry = JSON.parse(fs.readFileSync(path.join(root, "capabilities.json"), "utf8"));
const allowedStatuses = new Set(["local", "hosted", "optional", "limited", "planned"]);

test("capability registry has a supported schema and clear status definitions", () => {
  assert.equal(registry.schemaVersion, 1);
  assert.ok(registry.statusDefinitions && typeof registry.statusDefinitions === "object");
  for (const status of allowedStatuses) {
    assert.equal(typeof registry.statusDefinitions[status], "string", `missing definition for ${status}`);
  }
  assert.ok(Array.isArray(registry.capabilities));
  assert.ok(registry.capabilities.length >= 10);
});

test("every capability has a unique id, status, evidence, and honest runtime description", () => {
  const ids = new Set();
  for (const capability of registry.capabilities) {
    assert.match(capability.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.equal(ids.has(capability.id), false, `duplicate capability id: ${capability.id}`);
    ids.add(capability.id);
    assert.ok(capability.name && capability.runtime);
    assert.ok(allowedStatuses.has(capability.status), `invalid status for ${capability.id}`);
    assert.ok(Array.isArray(capability.providers));
    assert.ok(Array.isArray(capability.evidence) && capability.evidence.length > 0);
    assert.ok(Array.isArray(capability.limits));
    for (const file of capability.evidence) {
      assert.equal(fs.existsSync(path.join(root, file)), true, `missing evidence file for ${capability.id}: ${file}`);
    }
    if (capability.status === "planned") {
      assert.equal(capability.providers.length, 0, `planned capability must not claim an active provider: ${capability.id}`);
    }
    if (["hosted", "optional"].includes(capability.status)) {
      assert.ok(capability.providers.length > 0, `provider missing for ${capability.id}`);
    }
  }
});

test("autonomous coding capability remains limited until the full model-to-PR loop is verified", () => {
  const capability = registry.capabilities.find(item => item.id === "autonomous-code-generation");
  assert.equal(capability.status, "limited");
  assert.ok(Array.isArray(capability.acceptanceCriteria) && capability.acceptanceCriteria.length >= 7);
  assert.ok(capability.acceptanceCriteria.every(item => typeof item === "string" && item.length > 20));
  assert.match(capability.limits.join(" "), /GitHub Actions OIDC identity/i);
});

test("known incomplete capabilities are not labelled fully local or hosted", () => {
  const byId = Object.fromEntries(registry.capabilities.map(item => [item.id, item]));
  assert.equal(byId["scene-video"].status, "limited");
  assert.equal(byId["autonomous-code-generation"].status, "limited");
  assert.equal(byId["email-calendar-files"].status, "planned");
  assert.equal(byId["native-iphone-actions"].status, "limited");
  assert.ok(byId["native-iphone-actions"].evidence.includes("ios/App/LocalMediaView.swift"));
  assert.match(byId["native-iphone-actions"].runtime, /Photos & PDFs/);
  assert.match(byId["native-iphone-actions"].limits.join(" "), /20 MB.*100-page.*100,000-character/s);
  assert.match(byId["text-file-attachments"].limits.join(" "), /native iOS app has a separate local-only Photos\/PDF screen/);
  assert.equal(byId["local-image-generation"].status, "optional");
});

test("registry explicitly preserves free-tier and provider limitations", () => {
  const text = JSON.stringify(registry).toLowerCase();
  assert.match(text, /free inference quota/);
  assert.match(text, /no paid fallback/);
  assert.match(text, /provider content rules/);
  assert.match(text, /not native continuous frame-by-frame ai video/);
});
