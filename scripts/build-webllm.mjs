import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = "0.2.89";
const COMMIT = "df83db6cb05bd78daf0cb1afd8c5da550c4a7c6e";
const DEFAULT_SOURCE = path.join(ROOT, ".build", "web-llm");
const sourceDir = process.env.FREEDOM_WEBLLM_SOURCE_DIR
  ? path.resolve(process.env.FREEDOM_WEBLLM_SOURCE_DIR)
  : DEFAULT_SOURCE;

function run(command, args, cwd, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
  }
}

function capture(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: process.env,
    shell: process.platform === "win32"
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `${command} failed`);
  return result.stdout.trim();
}

async function sha256(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

if (sourceDir === DEFAULT_SOURCE) {
  await rm(path.join(ROOT, ".build"), { recursive: true, force: true });
  await mkdir(path.dirname(sourceDir), { recursive: true });
  run("git", [
    "clone", "--depth", "1", "--branch", `v${VERSION}`,
    "https://github.com/mlc-ai/web-llm", sourceDir
  ], ROOT);
}

const actualCommit = capture("git", ["rev-parse", "HEAD"], sourceDir);
if (actualCommit !== COMMIT) {
  throw new Error(`Refusing unpinned WebLLM source: expected ${COMMIT}, got ${actualCommit}`);
}
const upstreamPackage = JSON.parse(await readFile(path.join(sourceDir, "package.json"), "utf8"));
if (upstreamPackage.version !== VERSION) {
  throw new Error(`Expected WebLLM ${VERSION}, got ${upstreamPackage.version}`);
}

for (const file of ["webllm.bundle.js", "model-worker.bundle.js", "webllm-bundle-manifest.json"]) {
  await rm(path.join(ROOT, file), { force: true });
}

run("npm", ["ci", "--ignore-scripts"], sourceDir);
run("npm", ["run", "build"], sourceDir);
run("npm", ["exec", "--", "rollup", "-c", path.join(ROOT, "scripts", "webllm.rollup.config.mjs")], sourceDir, {
  FREEDOM_WEBLLM_SOURCE_DIR: sourceDir,
  FREEDOM_REPO_ROOT: ROOT
});

const bundleFiles = ["webllm.bundle.js", "model-worker.bundle.js"];
for (const file of bundleFiles) {
  const info = await stat(path.join(ROOT, file));
  if (!info.isFile() || info.size < 1024) throw new Error(`Generated bundle is missing or unexpectedly small: ${file}`);
}
const manifest = {
  name: "Project Freedom WebLLM runtime",
  version: VERSION,
  source: "https://github.com/mlc-ai/web-llm",
  sourceCommit: COMMIT,
  license: "Apache-2.0",
  files: Object.fromEntries(await Promise.all(bundleFiles.map(async file => [
    file,
    { sha256: await sha256(path.join(ROOT, file)) }
  ])))
};
await writeFile(
  path.join(ROOT, "webllm-bundle-manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
  "utf8"
);
if (sourceDir === DEFAULT_SOURCE) {
  await rm(path.join(ROOT, ".build"), { recursive: true, force: true });
}
process.stdout.write(`Built pinned WebLLM ${VERSION} (${COMMIT}) and verified bundle hashes.\n`);
