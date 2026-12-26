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
 * Runs fixed Node.js and Swift package profiles through a caller-supplied OS sandbox.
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
  if (Array.isArray(sandbox.profiles) && !sandbox.profiles.includes(profile)) {
    return {
      ok: false,
      status: "unavailable",
      reason: "The configured sandbox adapter does not support the requested verification profile."
    };
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError("Verification timeout must be between 1 and 300 seconds.");
  }
  if (signal?.aborted) return { ok: false, status: "cancelled", reason: "Verification was cancelled." };

  let executable;
  let args;
  if (profile === "node-test") {
    executable = process.execPath;
    args = ["--test", ...validateFiles(files, "test")];
  } else if (profile === "node-check") {
    const checked = validateFiles(files, "source");
    if (checked.length !== 1) throw new TypeError("node-check accepts exactly one source file per run.");
    executable = process.execPath;
    args = ["--check", checked[0]];
  } else if (profile === "swift-test") {
    if (files !== undefined && (!Array.isArray(files) || files.length !== 0)) {
      throw new TypeError("swift-test does not accept arbitrary file arguments.");
    }
    if (typeof workspace.readFile !== "function") {
      throw new TypeError("Swift verification requires the isolated workspace reader.");
    }
    try {
      const manifest = await workspace.readFile("ios/Package.swift");
      if (typeof manifest !== "string") throw new Error("manifest missing");
    } catch {
      throw new TypeError("Swift verification requires ios/Package.swift in the isolated workspace.");
    }
    executable = "swift";
    args = ["test", "--package-path", "ios", "--disable-automatic-resolution", "--scratch-path", "/build"];
  } else {
    throw new TypeError("Unsupported verification profile.");
  }

  await workspace.listChanges();
  if (profile !== "swift-test") {
    for (const file of args.slice(1)) await workspace.readFile(file);
  }
  if (typeof sandbox.checkAvailability === "function") {
    try {
      const status = await sandbox.checkAvailability({ profile });
      if (status?.available !== true) {
        return {
          ok: false,
          status: "unavailable",
          reason: typeof status?.reason === "string" ? status.reason.slice(0, 240) : "The requested sandbox profile is not available."
        };
      }
    } catch {
      return { ok: false, status: "unavailable", reason: "The requested sandbox profile could not be checked." };
    }
  }

  const request = Object.freeze({
    executable,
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
