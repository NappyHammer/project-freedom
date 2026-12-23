import fs from "node:fs";
import path from "node:path";

export function buildCapabilityAudit(registry) {
  if (!registry || registry.schemaVersion !== 1 || !Array.isArray(registry.capabilities)) {
    throw new TypeError("A valid Project Freedom capability registry is required.");
  }
  const counts = { local: 0, hosted: 0, optional: 0, limited: 0, planned: 0 };
  const rows = registry.capabilities.map(capability => {
    if (!Object.hasOwn(counts, capability.status)) {
      throw new TypeError(`Unknown capability status: ${capability.status}`);
    }
    counts[capability.status] += 1;
    return {
      id: capability.id,
      name: capability.name,
      status: capability.status,
      runtime: capability.runtime,
      providers: capability.providers,
      limits: capability.limits
    };
  });
  const gaps = rows.filter(row => ["limited", "planned"].includes(row.status));
  const markdown = [
    "# Project Freedom capability audit",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "This report is generated from capabilities.json. Status reflects the documented implementation inventory, not end-to-end certification on a particular device or account.",
    "",
    "## Capability totals",
    "",
    "| Status | Count |",
    "|---|---:|",
    ...Object.entries(counts).map(([status, count]) => `| ${status} | ${count} |`),
    "",
    "## Capability inventory",
    "",
    "| Capability | Status | Runtime | Providers | Limitations |",
    "|---|---|---|---|---|",
    ...rows.map(row => `| ${row.name} | ${row.status} | ${row.runtime} | ${row.providers.join(", ") || "None"} | ${row.limits.join(" ")} |`),
    "",
    "## Engineering gaps",
    "",
    ...(gaps.length ? gaps.map((row, index) => `${index + 1}. **${row.name}** (${row.status}): ${row.limits.join(" ")}`) : ["No limited or planned capabilities are recorded."]),
    "",
    "This is a source-level inventory. It does not certify that optional services are configured, that hosted quotas are available, or that a capability works on every device."
  ].join("\n");
  return { counts, rows, gaps, markdown };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const registryPath = process.argv[2] || "capabilities.json";
  const outputPath = process.argv[3] || "/tmp/project-freedom-capability-audit.md";
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const audit = buildCapabilityAudit(registry);
  fs.writeFileSync(outputPath, audit.markdown + "\n", "utf8");
  process.stdout.write(audit.markdown + "\n");
}
