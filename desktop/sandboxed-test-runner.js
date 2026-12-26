import path from "node:path";

const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;

function safeRelativePath(value) {
  if (typeof value !== "string" || value.length === 0 ||
      value.startsWith("/") || value.includes("\\") || value.includes("\0") ||
      /[\\u0000-\\u001f]/.test(value)) return false;
  return value.split("/").every(part =>
    part && part !== "." && part !== ".." &&
    !part.includes(":") && !part.startsWith("-") && !/[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\..*)?$/i.test(part)
  );
}
function boundedText(value) {
  if (typeof value !== "string") return "";
  const buffer = Buffer.from(value, "utf8");
  if (buffer.length <= MAX_OUTPUT_BYTES) return value;
  return buffer.subarray(0, MAX_OUTPUT_BYTES).toString("utf8") + "\n[output truncated]";
}
function validateFiles(files, kind) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 100) {
    throw new TypeError("A test run requires between 1 and 100 explicit workspace files.");
  }
  return files.map(file => {
    if (!safeRelativePath(file) || path.extname(file).toLowerCase() !== ".js" ||
        (kind === "test" && !/(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|\.(?:test|spec)\.js$/i.test(file))) {
      throw new TypeError("Test runner accepts only safe JavaScript test or source paths from the workspace.");
    }
    return file;
  });
}

/**
 * Runs a fixed Node.js test/check profile through a caller-supplied OS sandbox.
 * There is deliberately no unsandboxed child_process fallback.
 */
export async function runWorkspaceVerification({
  workspace,
  sandbox,
  profile = "node-test",
  files,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal
} = {}) {
  if (!workspace || typeof workspace.root !== "string" ||
      typeof workspace.listChanges !== "function") {
    throw new TypeError("An active isolated patch workspace is required.");
  }
  if (!sandbox || !["container", "os-sandbox"].includes(sandbox.isolation) ||
      typeof sandbox.run !== "function") {
    return {
      ok: false,
      status: "unavailable",
      reason: "A verified OS-level sandbox adapter is required; unsandboxed test execution is disabled."
    };
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError("Verification timeout must be between 1 and 300 seconds.");
  }
  if (signal?.aborted) return { ok: false, status: "cancelled", reason: "Verification was cancelled." };

  let args;
  if (profile === "node-test") {
    args = ["--test", ...validateFiles(files, "test")];
  } else if (profile === "node-check") {
    const checked = validateFiles(files, "source");
    if (checked.length !== 1) throw new TypeError("node-check accepts exactly one source file per run.");
    args = ["--check", checked[0]];
  } else {
    throw new TypeError("Unsupported verification profile.");
  }

  await workspace.listChanges();
  for (const file of args.slice(1)) await workspace.readFile(file);

  const request = Object.freeze({
    executable: process.execPath,
    args,
    cwd: workspace.root,
    filesystemScope: workspace.root,
    readOnlyPaths: [workspace.root],
    writablePaths: [],
    networkAccess: false,
    environment: Object.freeze({}),
    timeoutMs,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    signal
  });
  let result;
  try {
    result = await sandbox.run(request);
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") {
      return { ok: false, status: "cancelled", reason: "Verification was cancelled." };
    }
    return { ok: false, status: "failed", reason: "The sandbox adapter failed; internal error details were not retained." };
  }
  if (result?.cancelled === true) {
    return { ok: false, status: "cancelled", reason: "Verification was cancelled." };
  }
  if (!result || !Number.isInteger(result.exitCode) ||
      typeof result.timedOut !== "boolean") {
    return { ok: false, status: "failed", reason: "Sandbox returned an invalid verification result." };
  }
  if (result.timedOut) return {
    ok: false,
    status: "timed_out",
    exitCode: result.exitCode,
    stdout: boundedText(result.stdout),
    stderr: boundedText(result.stderr)
  };
  return {
    ok: result.exitCode === 0,
    status: result.exitCode === 0 ? "passed" : "failed",
    exitCode: result.exitCode,
    stdout: boundedText(result.stdout),
    stderr: boundedText(result.stderr)
  };
}
