import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/i;
const IMAGE_DIGEST = /^[A-Za-z0-9][A-Za-z0-9._/:+-]*@sha256:[a-f0-9]{64}$/i;

function validImage(value) {
  return typeof value === "string" && (IMAGE_ID.test(value) || IMAGE_DIGEST.test(value));
}

function validRelativePath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") ||
      value.includes("\\") || value.includes("\0") || /[\u0000-\u001f]/.test(value)) return false;
  return value.split("/").every(part =>
    part && part !== "." && part !== ".." && !part.startsWith("-") && !part.includes(":") &&
    !/[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part)
  );
}

function validateRequest(request) {
  if (!request || typeof request !== "object" ||
      typeof request.cwd !== "string" || !path.isAbsolute(request.cwd) ||
      request.filesystemScope !== request.cwd ||
      !Array.isArray(request.readOnlyPaths) ||
      request.readOnlyPaths.length !== 1 || request.readOnlyPaths[0] !== request.cwd ||
      !Array.isArray(request.writablePaths) || request.writablePaths.length !== 0 ||
      request.networkAccess !== false ||
      !request.environment || typeof request.environment !== "object" ||
      Object.keys(request.environment).length !== 0 ||
      !Number.isInteger(request.timeoutMs) || request.timeoutMs < 1_000 ||
      request.timeoutMs > MAX_TIMEOUT_MS ||
      !Number.isInteger(request.maxOutputBytes) || request.maxOutputBytes < 1 ||
      request.maxOutputBytes > MAX_OUTPUT_BYTES ||
      !Array.isArray(request.args) ||
      typeof request.executable !== "string") {
    throw new TypeError("Docker sandbox accepts only a bounded, workspace-scoped verification request.");
  }

  const executable = path.basename(request.executable).toLowerCase();
  if (executable === "swift") {
    if (request.args.length !== 6 ||
        request.args[0] !== "test" ||
        request.args[1] !== "--package-path" ||
        request.args[2] !== "ios" ||
        request.args[3] !== "--disable-automatic-resolution" ||
        request.args[4] !== "--scratch-path" ||
        request.args[5] !== "/build") {
      throw new TypeError("Docker sandbox accepts only the fixed Swift package test command.");
    }
    if (request.signal && typeof request.signal.addEventListener !== "function") {
      throw new TypeError("Invalid cancellation signal.");
    }
    return { executable: "swift", commandArgs: request.args };
  }

  if (executable !== "node" || request.args.length < 2) {
    throw new TypeError("Docker sandbox accepts only fixed Node or Swift verification commands.");
  }
  const [mode, ...files] = request.args;
  if ((mode !== "--test" && mode !== "--check") || files.length < 1 || files.length > 100 ||
      (mode === "--check" && files.length !== 1) ||
      files.some(file => !validRelativePath(file) ||
        path.extname(file).toLowerCase() !== ".js" ||
        (mode === "--test" && !/(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|\.(?:test|spec)\.js$/i.test(file)))) {
    throw new TypeError("Docker sandbox received an unsupported Node command or unsafe workspace path.");
  }
  if (request.signal && typeof request.signal.addEventListener !== "function") {
    throw new TypeError("Invalid cancellation signal.");
  }
  return { executable: "node", commandArgs: request.args };
}

function boundedCapture(shared, streamName) {
  const chunks = [];
  return {
    push(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (shared.remaining <= 0) {
        if (!shared.truncated) shared.truncatedStream = streamName;
        shared.truncated = true;
        return;
      }
      const part = buffer.subarray(0, shared.remaining);
      chunks.push(part);
      shared.remaining -= part.length;
      if (part.length < buffer.length) {
        if (!shared.truncated) shared.truncatedStream = streamName;
        shared.truncated = true;
      }
    },
    text() {
      return Buffer.concat(chunks).toString("utf8") +
        (shared.truncatedStream === streamName ? shared.marker : "");
    }
  };
}

function runProcess(spawnProcess, executable, args, options) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess(executable, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      reject(error);
      return;
    }

    const outputLimit = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    const marker = "\n[container output truncated]".slice(0, Math.min(
      outputLimit, Buffer.byteLength("\n[container output truncated]")
    ));
    const sharedOutput = {
      marker,
      remaining: Math.max(0, outputLimit - Buffer.byteLength(marker)),
      truncated: false,
      truncatedStream: null
    };
    const stdout = boundedCapture(sharedOutput, "stdout");
    const stderr = boundedCapture(sharedOutput, "stderr");
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    let killTimer;
    let forceTimer;
    let terminating = false;

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      clearTimeout(forceTimer);
      options.signal?.removeEventListener("abort", abort);
    };
    const finish = result => {
      if (settled) return;
      settled = true;
      cleanup();
      const complete = async () => {
        if ((result.timedOut || result.cancelled) && typeof options.onTerminate === "function") {
          try { await options.onTerminate(); } catch {}
        }
        resolve({
          ...result,
          stdout: stdout.text(),
          stderr: stderr.text()
        });
      };
      void complete();
    };
    const terminate = () => {
      if (terminating || settled) return;
      terminating = true;
      try { child.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
        forceTimer = setTimeout(() => {
          finish({
            exitCode: timedOut ? 124 : 130,
            timedOut,
            cancelled,
            signal: "SIGKILL"
          });
        }, 1_000);
        forceTimer.unref?.();
      }, 1_500);
      killTimer.unref?.();
    };
    const abort = () => {
      if (settled) return;
      cancelled = true;
      terminate();
    };
    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminate();
    }, options.timeoutMs);
    timeoutTimer.unref?.();

    child.stdout?.on("data", chunk => stdout.push(chunk));
    child.stderr?.on("data", chunk => stderr.push(chunk));
    child.once("error", error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
    child.once("close", (code, signal) => {
      finish({
        exitCode: Number.isInteger(code) ? code : (timedOut ? 124 : cancelled ? 130 : 125),
        timedOut,
        cancelled,
        signal: signal || null
      });
    });

    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Docker-backed verification adapter. It never pulls images and never falls
 * back to host execution. The caller must supply a locally available image
 * identified by immutable sha256 digest or image ID.
 */
export function createDockerSandboxAdapter({
  image,
  swiftImage,
  dockerExecutable = "docker",
  spawnProcess = spawn,
  memoryLimit = "1g",
  cpuLimit = "1",
  pidsLimit = 128
} = {}) {
  if (!validImage(image)) {
    throw new TypeError("A pinned immutable Node sandbox image ID or repository digest is required.");
  }
  if (swiftImage !== undefined && !validImage(swiftImage)) {
    throw new TypeError("The Swift sandbox image must also be pinned by immutable sha256 ID or digest.");
  }
  if (typeof dockerExecutable !== "string" || !dockerExecutable.trim() ||
      typeof spawnProcess !== "function") {
    throw new TypeError("A Docker executable and process adapter are required.");
  }
  if (memoryLimit !== "1g" || cpuLimit !== "1" || pidsLimit !== 128) {
    throw new TypeError("Sandbox resource limits are fixed by the verification policy.");
  }

  return Object.freeze({
    isolation: "container",
    image,
    swiftImage,
    profiles: Object.freeze([
      "node-test", "node-check",
      ...(swiftImage ? ["swift-test"] : [])
    ]),
    async checkAvailability({ profile } = {}) {
      if (profile !== undefined && !["node-test", "node-check", "swift-test"].includes(profile)) {
        return { available: false, reason: "The requested Docker verification profile is unsupported." };
      }
      const selectedImage = profile === "swift-test" ? swiftImage : image;
      if (!selectedImage) {
        return {
          available: false,
          reason: "A pinned Swift sandbox image is not configured for this profile."
        };
      }
      try {
        const result = await runProcess(
          spawnProcess,
          dockerExecutable,
          ["image", "inspect", selectedImage],
          { timeoutMs: 10_000 }
        );
        if (result.exitCode === 0 && !result.timedOut) return { available: true };
      } catch {}
      return {
        available: false,
        reason: "Docker is unavailable or the pinned image is not present locally. No image will be pulled."
      };
    },
    async run(request) {
      const { executable, commandArgs } = validateRequest(request);
      const containerImage = executable === "swift" ? swiftImage : image;
      if (!containerImage) {
        throw new TypeError("A pinned Swift sandbox image is required for swift-test.");
      }
      if (request.signal?.aborted) {
        return { exitCode: 130, timedOut: false, cancelled: true, stdout: "", stderr: "" };
      }

      const originalStat = await fs.lstat(request.cwd);
      if (originalStat.isSymbolicLink() || !originalStat.isDirectory()) {
        throw new TypeError("Sandbox workspace must be a real directory, not a symbolic link.");
      }
      const workspaceRoot = await fs.realpath(request.cwd);
      const canonicalStat = await fs.stat(workspaceRoot);
      if (!path.isAbsolute(workspaceRoot) || !canonicalStat.isDirectory() ||
          workspaceRoot.includes(",") || /[\r\n]/.test(workspaceRoot)) {
        throw new TypeError("Sandbox workspace path cannot be safely mounted by Docker.");
      }

      const containerName = "freedom-verification-" + randomUUID();
      const user = typeof process.getuid === "function" && typeof process.getgid === "function"
        ? [ "--user", `${process.getuid()}:${process.getgid()}` ]
        : [];

      const args = [
        "run", "--rm", "--pull=never", "--name=" + containerName, "--init",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "--pids-limit=128",
        "--memory=1g",
        "--memory-swap=1g",
        "--cpus=1",
        "--ulimit=nofile=256:256",
        "--stop-timeout=1",
        "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
        ...(executable === "swift" ? ["--tmpfs=/build:rw,nosuid,nodev,size=512m,mode=1777"] : []),
        ...user,
        "--mount", `type=bind,source=${workspaceRoot},target=/workspace,readonly`,
        "--workdir=/workspace",
        "--env=HOME=/tmp",
        "--env=TMPDIR=/tmp",
        "--env=PATH=/usr/local/swift/usr/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        containerImage,
        executable,
        ...commandArgs
      ];

      const result = await runProcess(spawnProcess, dockerExecutable, args, {
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
        signal: request.signal,
        onTerminate: async () => {
          await runProcess(
            spawnProcess,
            dockerExecutable,
            ["rm", "--force", containerName],
            { timeoutMs: 5_000 }
          );
        }
      });
      return {
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        cancelled: result.cancelled,
        stdout: result.stdout,
        stderr: result.stderr
      };
    }
  });
}
