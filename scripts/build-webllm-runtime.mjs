import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RELEASE_COMMIT = "df83db6cb05bd78daf0cb1afd8c5da550c4a7c6e";
const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));
const WORK_DIR = await mkdtemp(join(tmpdir(), "project-freedom-webllm-"));
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

try {
  const headers = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "Project-Freedom-runtime-builder"
  };
  if (process.env.GITHUB_TOKEN) headers.authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const response = await fetch("https://api.github.com/repos/mlc-ai/web-llm/commits/" + RELEASE_COMMIT, { headers });
  if (!response.ok) throw new Error("Unable to verify the pinned WebLLM upstream commit: HTTP " + response.status);
  const commit = await response.json();
  if (commit.sha !== RELEASE_COMMIT || commit.commit?.verification?.verified !== true) {
    throw new Error("Pinned WebLLM release commit is not the expected verified upstream commit.");
  }

  execFileSync("git", ["clone", "--filter=blob:none", "https://github.com/mlc-ai/web-llm.git", WORK_DIR], { stdio: "inherit" });
  execFileSync("git", ["-C", WORK_DIR, "checkout", "--detach", RELEASE_COMMIT], { stdio: "inherit" });
  const checkedOutCommit = execFileSync("git", ["-C", WORK_DIR, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (checkedOutCommit !== RELEASE_COMMIT) throw new Error("WebLLM checkout did not match the pinned commit.");
  const upstreamPackage = JSON.parse(await readFile(join(WORK_DIR, "package.json"), "utf8"));
  if (upstreamPackage.name !== "@mlc-ai/web-llm" || upstreamPackage.version !== "0.2.89") {
    throw new Error("Pinned WebLLM source package name or version did not match the reviewed release.");
  }

  const buildEnv = { ...process.env, HUSKY: "0" };
  execFileSync(npmCommand, ["ci"], { cwd: WORK_DIR, env: buildEnv, stdio: "inherit" });
  execFileSync(npmCommand, ["run", "build"], { cwd: WORK_DIR, env: buildEnv, stdio: "inherit" });

  const vendorDir = join(PROJECT_ROOT, "vendor");
  await mkdir(vendorDir, { recursive: true });
  await cp(join(WORK_DIR, "lib", "index.js"), join(vendorDir, "webllm-runtime.js"));
  await cp(join(WORK_DIR, "LICENSE"), join(vendorDir, "WEBLLM-LICENSE.txt"));

  execFileSync(process.execPath, ["scripts/vendor-webllm-runtime.mjs"], { cwd: PROJECT_ROOT, stdio: "inherit" });
  execFileSync(process.execPath, ["scripts/verify-webllm-runtime.mjs"], { cwd: PROJECT_ROOT, stdio: "inherit" });
} finally {
  await rm(WORK_DIR, { recursive: true, force: true });
}
