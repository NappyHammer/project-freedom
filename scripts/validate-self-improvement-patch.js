import fs from "node:fs";

const MAX_PATCH_BYTES = 100_000;
const ALLOWED_EXACT = new Set([
  "index.html",
  "styles.css",
  "README.md"
]);
const ALLOWED_PREFIXES = ["docs/", "tests/"];
const ALLOWED_TEST = /^backend\/src\/[^/]+\.test\.js$/;

export function validateSelfImprovementPatch(patch) {
  if (typeof patch !== "string" || !patch.trim()) {
    return { ok: false, error: "Patch is empty." };
  }
  if (Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES) {
    return { ok: false, error: "Patch exceeds the 100 KB limit." };
  }
  if (/\0|^GIT binary patch/m.test(patch) || /^(?:new|old) file mode 120000$/m.test(patch) ||
      /^similarity index /m.test(patch) || /^rename (?:from|to) /m.test(patch)) {
    return { ok: false, error: "Binary, symlink, and rename changes are not accepted." };
  }
  const headers = [...patch.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)];
  if (!headers.length) return { ok: false, error: "No standard Git diff file headers were found." };
  const sections = patch.split(/^diff --git /m).slice(1);
  const sectionMarkersMatch = sections.length === headers.length && sections.every((section, index) => {
    const lines = section.split("\n");
    const hunkIndex = lines.findIndex(line => line.startsWith("@@"));
    const metadata = lines.slice(0, hunkIndex < 0 ? lines.length : hunkIndex);
    const oldLine = metadata.find(line => line.startsWith("--- "));
    const newLine = metadata.find(line => line.startsWith("+++ "));
    const oldName = oldLine?.slice(4).split("\t")[0];
    const newName = newLine?.slice(4).split("\t")[0];
    const path = headers[index][2];
    return (oldName === "a/" + path || oldName === "/dev/null") && newName === "b/" + path;
  });
  if (!sectionMarkersMatch) {
    return { ok: false, error: "Diff file markers do not match the allowlisted file header." };
  }
  const paths = [];
  for (const match of headers) {
    const oldPath = match[1];
    const newPath = match[2];
    if (oldPath !== newPath && oldPath !== "/dev/null") {
      return { ok: false, error: "Renames and moves are not accepted." };
    }
    const path = newPath === "/dev/null" ? oldPath : newPath;
    const pathParts = path.split("/");
    const safePath = Boolean(path) && !path.startsWith("/") && !path.includes("\\\\") &&
      !/[\u0000-\u001f]/.test(path) &&
      pathParts.every(part => part && part !== "." && part !== ".." &&
        !part.startsWith("-") && !part.includes(":") && !/[. ]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part));
    const normalizedPath = path.toLowerCase();
    if (!safePath ||
        !(ALLOWED_EXACT.has(normalizedPath) || ALLOWED_PREFIXES.some(prefix => normalizedPath.startsWith(prefix)) || ALLOWED_TEST.test(normalizedPath))) {
      return { ok: false, error: `Path is outside the self-improvement allowlist: ${path}` };
    }
    if (normalizedPath === "tests/self-improvement-patch.test.js" ||
        /^(?:package-lock\.json|package\.json|backend\/wrangler\.toml|\.github\/|backend\/src\/(?:worker(?:\.test)?|access-auth(?:\.test)?|firebase-auth(?:\.test)?|github-actions-auth(?:\.test)?|action-policy(?:\.test)?|secret-vault(?:\.test)?)\.js)/.test(normalizedPath) ||
        /(?:^|\/)[^/]*(?:auth|secret|credential|worker|wrangler|safety|policy)[^/]*(?:\/|$)/.test(normalizedPath)) {
      return { ok: false, error: `Protected project configuration cannot be changed: ${path}` };
    }
    paths.push(path);
  }
  if (/^(?:old|new) mode /m.test(patch) || /^deleted file mode /m.test(patch)) {
    return { ok: false, error: "Self-improvement patches may add or modify files, not delete them." };
  }
  return { ok: true, paths: [...new Set(paths)] };
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const patchPath = process.argv[2];
  if (!patchPath) {
    process.stderr.write("Usage: node scripts/validate-self-improvement-patch.js <patch-file>\n");
    process.exit(2);
  }
  const result = validateSelfImprovementPatch(fs.readFileSync(patchPath, "utf8"));
  if (!result.ok) {
    process.stderr.write(result.error + "\n");
    process.exit(1);
  }
  process.stdout.write("Patch paths approved for isolated testing:\n" + result.paths.map(path => "- " + path).join("\n") + "\n");
}
