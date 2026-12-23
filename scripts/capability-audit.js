import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

export function buildCapabilityAudit(files) {
  const read = name => String(files[name] || "");
  const has = (name, pattern) => pattern.test(read(name));
  const rows = [
    {
      area: "Unified assistant",
      status: has("index.html", /id=["']unified-form["']/) && has("app.js", /unified-form/)
        ? "foundation present" : "missing",
      evidence: "Central chat composer and request routing."
    },
    {
      area: "Web research",
      status: has("backend/src/agent-runtime.js", /async function webSearch/) &&
        has("backend/src/agent-runtime.js", /Promise\.allSettled\(providers\.map\(runProvider\)\)/)
        ? "multi-provider foundation present" : "missing",
      evidence: "Parallel public search providers with result aggregation."
    },
    {
      area: "Image generation",
      status: has("backend/src/agent-runtime.js", /generateAgentImage/) &&
        has("app.js", /comfy-image/)
        ? "hosted and optional local foundations present" : "partial or missing",
      evidence: "Hosted image model plus optional ComfyUI connection; provider restrictions still apply."
    },
    {
      area: "Video creation",
      status: has("app.js", /video/) ? "interim tools present" : "missing",
      evidence: "Do not treat montage/compilation as true generative video; long-form generation remains unverified."
    },
    {
      area: "Isolated self-improvement",
      status: has(".github/workflows/self-improvement-patch.yml", /git apply --check/) &&
        has("scripts/validate-self-improvement-patch.js", /ALLOWED_EXACT/)
        ? "isolated patch validation present" : "missing",
      evidence: "Allowlisted diffs are tested in a disposable runner before PR creation."
    },
    {
      area: "Autonomous model-to-code loop",
      status: has(".github/workflows/self-improvement-patch.yml", /workflow_dispatch/) &&
        !has("backend/src/agent-runtime.js", /generateSelfImprovementPatch/)
        ? "manual handoff; automation gap remains" : "requires verification",
      evidence: "The model does not yet generate and hand off patches automatically."
    },
    {
      area: "Approval and security controls",
      status: has("backend/src/worker.js", /approvedPayloadDigest/) &&
        has("scripts/validate-self-improvement-patch.js", /Protected project configuration/)
        ? "protected foundation present" : "requires review",
      evidence: "Task approvals are payload-bound; patch paths exclude sensitive runtime/configuration files."
    },
    {
      area: "Independent model council",
      status: "not integrated",
      evidence: "No verified multi-model evaluation or automatic model fallback is established."
    },
    {
      area: "Email, calendar, and device actions",
      status: "not integrated",
      evidence: "No verified native account/device action adapters are present in this runtime."
    }
  ];
  const generatedAt = new Date().toISOString();
  const markdown = [
    "# Project Freedom capability audit",
    "",
    `Generated: ${generatedAt}`,
    "",
    "This is a source-level capability inventory, not an end-to-end runtime certification.",
    "",
    "| Area | Status | Evidence / limitation |",
    "|---|---|---|",
    ...rows.map(row => `| ${row.area} | ${row.status} | ${row.evidence} |`),
    "",
    "## Next engineering priorities",
    "",
    "1. Connect model-generated structured patch proposals to the isolated patch runner without exposing repository credentials to model prompts.",
    "2. Add independent review and a measured capability benchmark before proposing a patch.",
    "3. Implement real video generation and long-form rendering only when a verified free engine is available.",
    "4. Add optional account/device connectors through explicit, least-privilege permissions.",
    "5. Keep production deployment and sensitive permission changes separately gated."
  ].join("\n");
  return { generatedAt, rows, markdown };
}

function load(paths) {
  const files = {};
  for (const file of paths) {
    try { files[file] = fs.readFileSync(path.join(ROOT, file), "utf8"); }
    catch { files[file] = ""; }
  }
  return files;
}

const AUDIT_FILES = [
  "index.html", "app.js", "backend/src/agent-runtime.js", "backend/src/worker.js",
  ".github/workflows/self-improvement-patch.yml", "scripts/validate-self-improvement-patch.js"
];

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const audit = buildCapabilityAudit(load(AUDIT_FILES));
  const output = process.argv[2] || "/tmp/project-freedom-capability-audit.md";
  fs.writeFileSync(output, audit.markdown + "\n", "utf8");
  process.stdout.write(audit.markdown + "\n");
}
