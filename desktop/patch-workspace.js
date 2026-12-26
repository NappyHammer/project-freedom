import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const SKIP = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".cache", ".turbo", "vendor", ".venv", "venv"]);
const SECRET = /(?:^|[._-])(?:secrets?|credentials?|private|signing|certificates?)(?:[._-]|$)|(?:^|\/)(?:\.env(?:\..*)?|.*\.pem|.*\.key)$/i;
const PROTECTED = [
  /^scripts\/validate-self-improvement-patch\.js$/,
  /^tests\/self-improvement-patch\.test\.js$/,
  /^\.github\//,
  /^backend\//,
  /^(?:app\.js|firebase-config\.js|capabilities\.json|sw\.js|model-worker\.js)$/,
  /^ios\/(?:project\.yml|Package\.swift|App\/(?:ProjectFreedomApp|ActionApprovalsView|ProjectFreedomIntents|LocalModelSession|LocalModelsView|LocalMediaView)\.swift|App\/ProjectFreedom\.entitlements|Sources\/FreedomCore\/(?:FirebaseAuthentication|FreedomAPIClient|FreedomAPIConfiguration|FreedomAccessMode|LocalConversationStore|MemoryStore|DevicePairing|DesktopPairingClient|LocalModelVault|FreedomLocalModelMemoryBudget|FreedomLocalLlamaEngine|FreedomLlamaTransformer|FreedomMetalTensorExecutor|GGUFInspector|GGUFTensorDecoder|PocketPalClient)\.swift)$/i,
  /^core\/(?:permissions|security|self-improvement-policy)(?:\.js)?(?:\/|$)/,
  /^core\/(?:browser-capabilities|capability-registry|desktop-trust-session|development-cycle|legacy-memory|memory-store|model-lifecycle|model-runtime|node-file-memory-adapter|session-epoch|task-orchestrator|agent-loop|verified-module)(?:\.js)?(?:\/|$)/,
  /^desktop\/(?:agent-loop|certificate-manager)(?:\.test)?\.js$/,
  /^desktop\/(?:development-learning-store|docker-sandbox-adapter|freedom-runtime|model-development-stages|owned-gguf-model-adapter|owned-gguf-model-config|pairing-device-store|pairing-manager|patch-workspace|project-inspector|runtime|sandboxed-test-runner|start|windows-sandbox)(?:\.test)?\.js$/,
  /^desktop\/windows\//,
  /^tests\/(?:development-cycle|self-improvement-policy)\.test\.js$/,
  /(?:^|\/)(?:secrets?|credentials?|signing|certificates?)(?:[._-][^/]+|\/|$)/i,
  /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/
];
const TEXT_EXTENSIONS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".swift", ".py", ".rs",
  ".go", ".java", ".kt", ".json", ".md", ".txt", ".html", ".css", ".yml",
  ".yaml", ".toml", ".xml", ".sh", ".ps1", ".properties", ".plist"
]);
const MAX_FILES = 12;
const MAX_CHANGED_LINES = 2000;
const MAX_REVIEW_FILE_BYTES = 128 * 1024;
const MAX_REVIEW_TOTAL_BYTES = 512 * 1024;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const EXISTING_TEST_FILE = /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|\.(?:test|spec)\.[^.]+$/i;

function validPath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") ||
      value.includes("\\") || value.includes("\0") || /[\u0000-\u001f]/.test(value)) return false;
  return value.split("/").every(part =>
    part && part !== "." && part !== ".." && !part.startsWith("-") &&
    !part.includes(":") && !/[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)
  );
}
function protectedPath(value) {
  // Windows and default macOS filesystems are case-insensitive. Apply
  // case-insensitive matching to every protected-path rule.
  return PROTECTED.some(pattern => {
    const flags = pattern.flags.includes("i") ? pattern.flags : pattern.flags + "i";
    return new RegExp(pattern.source, flags).test(value);
  }) || SECRET.test(value);
}
function readProtectedPath(value) {
  // SwiftPM's manifest is required for the fixed offline verification profile.
  // It is copied/read for verification but remains immutable to every patch.
  return protectedPath(value) && value !== "ios/Package.swift";
}
function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}
function lineCount(value) {
  return value.length ? value.split("\n").length : 0;
}
function changeLines(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  return {
    additions: b.length - prefix - suffix,
    deletions: a.length - prefix - suffix
  };
}
async function ensureSafeParents(root, relative) {
  const parts = relative.split("/");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Workspace path contains an unsafe parent.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await fs.mkdir(current);
    }
  }
  return path.join(root, relative);
}

/**
 * Creates a disposable copy of an explicitly selected project. Edits are
 * confined to this workspace; the original project is never modified.
 */
export async function createIsolatedPatchWorkspace(projectDirectory, options = {}) {
  if (typeof projectDirectory !== "string" || !projectDirectory.trim()) {
    throw new TypeError("An explicit project directory is required.");
  }
  const sourceRoot = await fs.realpath(projectDirectory);
  const sourceStat = await fs.stat(sourceRoot);
  if (!sourceStat.isDirectory()) throw new TypeError("The project path must be a directory.");
  const parent = options.workspaceParent ? await fs.realpath(options.workspaceParent) : os.tmpdir();
  const parentStat = await fs.stat(parent);
  if (!parentStat.isDirectory()) throw new TypeError("Workspace parent must be a directory.");
  const parentRelative = path.relative(sourceRoot, parent);
  if (parentRelative === "" || (!parentRelative.startsWith("..") && !path.isAbsolute(parentRelative))) {
    throw new TypeError("Workspace parent cannot be inside the selected project.");
  }

  const root = await fs.mkdtemp(path.join(parent, "project-freedom-work-"));
  const baseline = new Map();
  let totalBytes = 0;
  let scanned = 0;
  let visitedEntries = 0;
  let closed = false;
  const limits = { maxFiles: 1000, maxEntries: 5000, maxDepth: 10, maxFileBytes: MAX_FILE_BYTES, maxTotalBytes: MAX_TOTAL_BYTES };
  const queue = [{ source: sourceRoot, relative: "", depth: 0 }];

  try {
    while (queue.length && baseline.size < limits.maxFiles && totalBytes < limits.maxTotalBytes && visitedEntries < limits.maxEntries) {
      const current = queue.shift();
      const entries = await fs.readdir(current.source, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (baseline.size >= limits.maxFiles || totalBytes >= limits.maxTotalBytes || visitedEntries >= limits.maxEntries) break;
        visitedEntries += 1;
        const relative = current.relative ? current.relative + "/" + entry.name : entry.name;
        if (!validPath(relative) || readProtectedPath(relative) || SECRET.test(relative) || entry.isSymbolicLink()) continue;
        const sourcePath = path.join(current.source, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP.has(entry.name) && current.depth < limits.maxDepth) {
            queue.push({ source: sourcePath, relative, depth: current.depth + 1 });
          }
          continue;
        }
        if (!entry.isFile() || !TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
        const handle = await fs.open(sourcePath, "r");
        let content;
        try {
          const opened = await handle.stat();
          const currentStat = await fs.lstat(sourcePath);
          if (!opened.isFile() || currentStat.isSymbolicLink() ||
              opened.dev !== currentStat.dev || opened.ino !== currentStat.ino ||
              opened.size > limits.maxFileBytes || totalBytes + opened.size > limits.maxTotalBytes) continue;
          content = await handle.readFile("utf8");
        } finally {
          await handle.close();
        }
        const destination = path.join(root, relative);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, content, { flag: "wx", mode: 0o600 });
        baseline.set(relative, digest(content));
        totalBytes += Buffer.byteLength(content);
        scanned += 1;
      }
    }
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true });
    throw error;
  }

  function assertOpen() {
    if (closed) throw new Error("Patch workspace is closed.");
  }
  async function readFile(relative) {
    assertOpen();
    if (!validPath(relative) || readProtectedPath(relative)) throw new TypeError("Unsafe or protected workspace path.");
    const target = path.join(root, relative);
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Workspace file is not a regular file.");
    return fs.readFile(target, "utf8");
  }
  async function writeFile(relative, content) {
    assertOpen();
    if (!validPath(relative) || protectedPath(relative)) throw new TypeError("Unsafe or protected patch path.");
    if (baseline.has(relative) && EXISTING_TEST_FILE.test(relative)) {
      throw new Error("Existing test files are read-only; add a new regression test instead.");
    }
    if (typeof content !== "string" || Buffer.byteLength(content) > MAX_FILE_BYTES) {
      throw new TypeError("Patch content must be text no larger than 512 KiB.");
    }
    const target = await ensureSafeParents(root, relative);
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Patch target is not a regular workspace file.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const before = await fs.readFile(target, "utf8").catch(error => error.code === "ENOENT" ? "" : Promise.reject(error));
    const existed = baseline.has(relative) || before.length > 0;
    const changes = changeLines(before, content);
    const currentChanges = await listChanges();
    const current = currentChanges.filter(item => item.path !== relative);
    const changedFiles = current.length + (before === content ? 0 : 1);
    const changedLines = current.reduce((sum, item) => sum + item.additions + item.deletions, 0) +
      (before === content ? 0 : changes.additions + changes.deletions);
    if (changedFiles > MAX_FILES || changedLines > MAX_CHANGED_LINES) {
      throw new Error("Patch exceeds the 12-file or 2,000-changed-line workspace limit.");
    }
    await fs.writeFile(target, content, { mode: 0o600 });
    return {
      path: relative,
      ...changes,
      created: !existed,
      beforeHash: baseline.get(relative) ?? (before.length > 0 ? digest(before) : null),
      afterHash: digest(content)
    };
  }
  async function listChanges() {
    assertOpen();
    const changed = [];
    const candidates = new Set(baseline.keys());
    async function walk(directory, prefix = "") {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const relative = prefix ? prefix + "/" + entry.name : entry.name;
        if (entry.isSymbolicLink()) throw new Error("Unexpected symbolic link inside patch workspace.");
        if (entry.isDirectory()) await walk(path.join(directory, entry.name), relative);
        else if (entry.isFile()) candidates.add(relative);
      }
    }
    await walk(root);
    for (const relative of [...candidates].sort()) {
      if (!validPath(relative) || protectedPath(relative)) continue;
      const target = path.join(root, relative);
      const content = await fs.readFile(target, "utf8").catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
      if (content === null) {
        const original = await findOriginal(relative);
        if (original !== null) {
          const diff = changeLines(original, "");
          changed.push({
            path: relative, ...diff, deleted: true,
            beforeHash: baseline.get(relative) ?? digest(original),
            afterHash: null
          });
        }
        continue;
      }
      const original = await findOriginal(relative);
      if (original !== content) changed.push({
        path: relative,
        ...changeLines(original ?? "", content),
        created: original === null,
        beforeHash: original === null ? null : (baseline.get(relative) ?? digest(original)),
        afterHash: digest(content)
      });
    }
    return changed;
  }
  async function patchFingerprint() {
    const changes = await listChanges();
    const canonical = changes.map(change => ({
      path: change.path,
      additions: change.additions,
      deletions: change.deletions,
      created: change.created === true,
      deleted: change.deleted === true,
      beforeHash: change.beforeHash ?? null,
      afterHash: change.afterHash ?? null
    }));
    return digest(JSON.stringify(canonical));
  }
  async function getReviewChanges() {
    assertOpen();
    const changes = await listChanges();
    const review = [];
    let totalBytes = 0;
    for (const change of changes) {
      const before = await findOriginal(change.path);
      const after = change.deleted ? null : await readFile(change.path);
      const fileBytes = Buffer.byteLength(before ?? "", "utf8") + Buffer.byteLength(after ?? "", "utf8");
      if (fileBytes > MAX_REVIEW_FILE_BYTES || totalBytes > MAX_REVIEW_TOTAL_BYTES - fileBytes) {
        throw new Error("The complete review diff exceeds the bounded review payload limit.");
      }
      totalBytes += fileBytes;
      review.push({
        path: change.path, before, after,
        created: change.created === true, deleted: change.deleted === true,
        beforeHash: change.beforeHash ?? null, afterHash: change.afterHash ?? null
      });
    }
    return review;
  }
  async function findOriginal(relative) {
    if (!baseline.has(relative)) return null;
    // The immutable source snapshot is represented by its digest; recover the
    // original content from a private snapshot stored alongside the workspace.
    return originalContents.get(relative) ?? null;
  }
  const originalContents = new Map();
  for (const relative of baseline.keys()) {
    originalContents.set(relative, await fs.readFile(path.join(root, relative), "utf8"));
  }
  return {
    id: path.basename(root),
    root,
    sourceLabel: path.basename(sourceRoot),
    scannedFiles: scanned,
    scannedEntries: visitedEntries,
    async readFile(relative) { return readFile(relative); },
    async writeFile(relative, content) { return writeFile(relative, content); },
    async listChanges() { return listChanges(); },
    async patchFingerprint() { return patchFingerprint(); },
    async getReviewChanges() { return getReviewChanges(); },
    async close() {
      if (closed) return;
      closed = true;
      await fs.rm(root, { recursive: true, force: true });
    }
  };
}
