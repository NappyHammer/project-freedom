import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 1500,
  maxDepth: 8,
  maxManifestBytes: 64 * 1024
});
const SKIP_DIRECTORIES = new Set([
  ".git", "node_modules", ".next", "dist", "build", "coverage",
  "vendor", ".cache", ".turbo", ".venv", "venv"
]);
const SECRET_PATH = /(?:^|[._-])(?:secrets?|credentials?|private|signing|certificates?)(?:[._-]|$)|(?:^|\/)(?:\.env(?:\..*)?|.*\.pem|.*\.key)$/i;
const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".swift", ".py", ".rs", ".go", ".java", ".kt"]);
const TEST_SEGMENT = /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|\.(?:test|spec)\.[^.]+$/i;

function safeRelativePath(value) {
  return typeof value === "string" && value.length > 0 &&
    !value.includes("\\") && !value.startsWith("/") &&
    value.split("/").every(part => part && part !== "." && part !== "..");
}

function boundedInteger(value, fallback, max) {
  return Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback;
}

/**
 * Read-only, bounded inventory of an explicitly selected project directory.
 * It reports names and metadata only; it never reads source contents or follows
 * symlinks. Package scripts are reported as data and are never executed.
 */
export async function inspectProject(rootDirectory, options = {}) {
  if (typeof rootDirectory !== "string" || !rootDirectory.trim()) {
    throw new TypeError("An explicit project directory is required.");
  }
  const limits = {
    maxEntries: boundedInteger(options.maxEntries, DEFAULT_LIMITS.maxEntries, 5000),
    maxDepth: boundedInteger(options.maxDepth, DEFAULT_LIMITS.maxDepth, 12),
    maxManifestBytes: boundedInteger(options.maxManifestBytes, DEFAULT_LIMITS.maxManifestBytes, 128 * 1024)
  };
  const root = await fs.realpath(rootDirectory);
  const rootStat = await fs.stat(root);
  if (!rootStat.isDirectory()) throw new TypeError("The selected project path must be a directory.");

  const files = [];
  const directories = [];
  const skipped = { symlinks: 0, protected: 0, oversizedManifests: 0, unreadable: 0, limitReached: false };
  const queue = [{ absolute: root, relative: "", depth: 0 }];
  let visited = 0;
  let packageScripts = {};

  while (queue.length && visited < limits.maxEntries) {
    const current = queue.shift();
    let entries;
    try {
      entries = await fs.readdir(current.absolute, { withFileTypes: true });
    } catch {
      skipped.unreadable += 1;
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (visited >= limits.maxEntries) {
        skipped.limitReached = true;
        break;
      }
      const relative = current.relative ? current.relative + "/" + entry.name : entry.name;
      if (!safeRelativePath(relative) || SECRET_PATH.test(relative)) {
        skipped.protected += 1;
        continue;
      }
      if (entry.isSymbolicLink()) {
        skipped.symlinks += 1;
        continue;
      }
      visited += 1;
      const absolute = path.join(current.absolute, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name) || current.depth >= limits.maxDepth) continue;
        directories.push(relative);
        queue.push({ absolute, relative, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = await fs.lstat(absolute).catch(() => null);
      if (!stat?.isFile()) continue;
      const record = { path: relative, bytes: stat.size, extension: path.extname(entry.name).toLowerCase() };
      files.push(record);

      if (relative === "package.json") {
        if (stat.size > limits.maxManifestBytes) {
          skipped.oversizedManifests += 1;
        } else {
          try {
            const manifest = JSON.parse(await fs.readFile(absolute, "utf8"));
            if (manifest && typeof manifest.scripts === "object" && manifest.scripts && !Array.isArray(manifest.scripts)) {
              packageScripts = Object.fromEntries(
                Object.entries(manifest.scripts)
                  .filter(([name, command]) => /^[a-zA-Z0-9:_-]{1,64}$/.test(name) &&
                    typeof command === "string" && command.length <= 240)
                  .slice(0, 40)
              );
            }
          } catch {
            skipped.unreadable += 1;
          }
        }
      }
    }
  }
  if (queue.length) skipped.limitReached = true;

  const sourceFiles = files.filter(file => SOURCE_EXTENSIONS.has(file.extension));
  const testFiles = sourceFiles.filter(file => TEST_SEGMENT.test(file.path));
  return {
    rootLabel: path.basename(root),
    scannedEntries: visited,
    limits,
    directories: directories.slice(0, 500),
    files: files.slice(0, 1000),
    summary: {
      fileCount: files.length,
      directoryCount: directories.length,
      sourceFileCount: sourceFiles.length,
      testFileCount: testFiles.length,
      sourceExtensions: [...new Set(sourceFiles.map(file => file.extension))].sort()
    },
    packageScripts,
    skipped
  };
}
