import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const runtimePath = new URL("../vendor/webllm-runtime.js", import.meta.url);
const licensePath = new URL("../vendor/WEBLLM-LICENSE.txt", import.meta.url);
let source = await readFile(runtimePath, "utf8");
const license = await readFile(licensePath, "utf8");
if (!license.includes("Apache License")) throw new Error("The upstream WebLLM Apache-2.0 license file is missing or invalid.");
source = source.replace(/\n?\/\/# sourceMappingURL=.*$/m, "");

const specifiers = [
  ...source.matchAll(/(?:^|\n)\s*import\s+(?:[^;\n]*?\s+from\s*)?["']([^"']+)["']/g),
  ...source.matchAll(/(?:^|\n)\s*export\s+[^;\n]*?\s+from\s*["']([^"']+)["']/g),
  ...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)
].map(match => match[1]);
const external = [...new Set(specifiers.filter(specifier =>
  !specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("data:")
))];
if (specifiers.length) {
  throw new Error("WebLLM runtime must be a single self-contained module; unresolved imports: " + specifiers.join(", "));
}
if (/\\bimport\\s*\\(/.test(source)) {
  throw new Error("WebLLM runtime contains a dynamic module import and cannot be integrity-loaded as one verified file.");
}
if (source.includes("esm.run/@mlc-ai/web-llm")) {
  throw new Error("The vendored WebLLM bundle still references esm.run.");
}
for (const symbol of ["CreateWebWorkerMLCEngine", "WebWorkerMLCEngineHandler", "prebuiltAppConfig"]) {
  if (!source.includes(symbol)) throw new Error("The WebLLM bundle is missing required export: " + symbol);
}

await writeFile(runtimePath, source);
const bytes = Buffer.from(source);
const manifest = {
  package: "@mlc-ai/web-llm",
  version: "0.2.89",
  upstreamCommit: "df83db6cb05bd78daf0cb1afd8c5da550c4a7c6e",
  file: "webllm-runtime.js",
  license: "Apache-2.0",
  licenseFile: "WEBLLM-LICENSE.txt",
  sha256: createHash("sha256").update(bytes).digest("hex"),
  bytes: bytes.length
};
await writeFile(new URL("../vendor/webllm-runtime.json", import.meta.url), JSON.stringify(manifest, null, 2) + "\n");
process.stdout.write("Built verified WebLLM 0.2.89 bundle: " + manifest.bytes + " bytes, SHA-256 " + manifest.sha256 + "\n");
