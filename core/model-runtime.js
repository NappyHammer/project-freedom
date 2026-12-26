/**
 * Provider-neutral model runtime contracts for Project Freedom.
 *
 * This module deliberately contains no browser, iOS, desktop, or vendor APIs.
 * Platform/provider adapters implement the small contract below and are
 * selected explicitly by the caller's execution policy.
 */

const EXECUTION_KINDS = new Set(["local", "user-hosted", "hosted"]);
const ADAPTER_OWNERS = new Set(["project-freedom", "third-party"]);

function validId(value) {
  return typeof value === "string" && /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(value);
}

function validateAdapter(adapter) {
  if (!adapter || typeof adapter !== "object" || !validId(adapter.id)) {
    throw new TypeError("A model adapter requires a stable lowercase id.");
  }
  if (!EXECUTION_KINDS.has(adapter.execution)) {
    throw new TypeError(`Unsupported execution kind for adapter ${adapter.id}.`);
  }
  if (adapter.owner !== undefined && !ADAPTER_OWNERS.has(adapter.owner)) {
    throw new TypeError(`Unsupported adapter owner for ${adapter.id}.`);
  }
  if (!Array.isArray(adapter.tasks) || !adapter.tasks.length ||
      adapter.tasks.some(task => typeof task !== "string" || !task.trim())) {
    throw new TypeError(`Model adapter ${adapter.id} must declare supported tasks.`);
  }
  if (typeof adapter.checkAvailability !== "function" ||
      typeof adapter.generate !== "function") {
    throw new TypeError(`Model adapter ${adapter.id} must implement checkAvailability and generate.`);
  }
}

/**
 * A registry of replaceable inference adapters.
 *
 * Hosted adapters are never selected unless allowHosted is explicitly true.
 * Failed/unavailable adapters produce diagnostics; they never trigger an
 * implicit switch to a different provider.
 */
export class ModelRuntimeRegistry {
  #adapters = new Map();
  #sealed = false;

  register(adapter) {
    if (this.#sealed) throw new Error("Model runtime registry is sealed.");
    validateAdapter(adapter);
    if (this.#adapters.has(adapter.id)) {
      throw new Error(`Model adapter already registered: ${adapter.id}`);
    }
    this.#adapters.set(adapter.id, Object.freeze({
      ...adapter,
      tasks: Object.freeze([...adapter.tasks])
    }));
    return this;
  }

  seal() {
    this.#sealed = true;
    return this;
  }

  list() {
    return [...this.#adapters.values()].map(adapter => ({
      id: adapter.id,
      execution: adapter.execution,
      tasks: [...adapter.tasks],
      provider: adapter.provider || adapter.id,
      owner: adapter.owner || "third-party"
    }));
  }

  async disposeAll() {
    const results = await Promise.all([...this.#adapters.values()].map(async adapter => {
      if (typeof adapter.dispose !== "function") return { adapterId: adapter.id, disposed: false };
      try {
        await adapter.dispose();
        return { adapterId: adapter.id, disposed: true };
      } catch (error) {
        return {
          adapterId: adapter.id,
          disposed: false,
          reason: error instanceof Error ? error.message : "Adapter disposal failed."
        };
      }
    }));
    return {
      disposed: results.filter(result => result.disposed).length,
      failures: results.filter(result => !result.disposed && result.reason)
    };
  }

  async resolve({
    task,
    allowHosted = false,
    preferredExecution = ["local"],
    context = {},
    independenceMode = false,
    availabilityTimeoutMs = 10_000
  } = {}) {
    if (typeof task !== "string" || !task.trim()) {
      throw new TypeError("A model task is required.");
    }
    if (!Array.isArray(preferredExecution) ||
        preferredExecution.some(kind => !EXECUTION_KINDS.has(kind))) {
      throw new TypeError("preferredExecution contains an unsupported execution kind.");
    }
    if (!Number.isInteger(availabilityTimeoutMs) ||
        availabilityTimeoutMs < 1 || availabilityTimeoutMs > 60_000) {
      throw new TypeError("Availability timeout must be between 1 and 60,000 milliseconds.");
    }

    const order = [...new Set(preferredExecution)];
    if (allowHosted && !order.includes("hosted")) order.push("hosted");
    const diagnostics = [];

    for (const execution of order) {
      if (execution === "hosted" && !allowHosted) continue;
      for (const adapter of this.#adapters.values()) {
        if (adapter.execution !== execution || !adapter.tasks.includes(task)) continue;
        if (independenceMode && (adapter.owner !== "project-freedom" || execution === "hosted")) {
          diagnostics.push({ adapterId: adapter.id, available: false,
            reason: "Independence mode permits only Project Freedom-owned local runtimes." });
          continue;
        }
        let readiness;
        const availabilityController = new AbortController();
        let availabilityError;
        const availabilityDeadline = new Promise((_, reject) => {
          availabilityController.signal.addEventListener("abort", () => {
            availabilityError = availabilityController.signal.reason instanceof Error
              ? availabilityController.signal.reason
              : new Error("Adapter availability check timed out.");
            reject(availabilityError);
          }, { once: true });
        });
        const availabilityTimer = setTimeout(() => {
          const error = new Error("Adapter availability check timed out.");
          error.name = "TimeoutError";
          availabilityController.abort(error);
        }, availabilityTimeoutMs);
        try {
          readiness = await Promise.race([
            Promise.resolve().then(() =>
              adapter.checkAvailability(context, { signal: availabilityController.signal })
            ),
            availabilityDeadline
          ]);
        } catch (error) {
          diagnostics.push({ adapterId: adapter.id, available: false,
            reason: error instanceof Error ? error.message : "Availability check failed." });
          continue;
        } finally {
          clearTimeout(availabilityTimer);
        }
        if (readiness === true || readiness?.available === true) {
          return {
            available: true,
            adapter,
            adapterId: adapter.id,
            execution: adapter.execution,
            diagnostics
          };
        }
        diagnostics.push({
          adapterId: adapter.id,
          available: false,
          reason: typeof readiness?.reason === "string" && readiness.reason
            ? readiness.reason
            : "Adapter is not ready."
        });
      }
    }

    return {
      available: false,
      adapter: null,
      adapterId: null,
      execution: null,
      reason: independenceMode
        ? "No Project Freedom-owned local model runtime is ready. Third-party and hosted adapters are disabled in independence mode."
        : allowHosted
          ? "No configured model adapter is ready for this task."
          : "No configured local model adapter is ready. Hosted inference was not enabled; user-hosted execution must be explicitly requested.",
      diagnostics
    };
  }

  async generate(request, options = {}) {
    if (!request || typeof request.task !== "string" || !request.task.trim() ||
        typeof request.prompt !== "string" || !request.prompt.trim() ||
        request.prompt.length > 1_000_000) {
      throw new TypeError("A model request requires a task and a prompt between 1 and 1,000,000 characters.");
    }
    const maxOutputTokens = options.maxOutputTokens ?? 2048;
    if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192) {
      throw new TypeError("Model output token limit must be between 1 and 8,192.");
    }
    const timeoutMs = options.timeoutMs ?? 120_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
      throw new TypeError("Model timeout must be between 1 and 600,000 milliseconds.");
    }
    if (options.signal !== undefined &&
        (!options.signal || typeof options.signal.addEventListener !== "function" ||
         typeof options.signal.aborted !== "boolean")) {
      throw new TypeError("Model cancellation requires a valid AbortSignal.");
    }
    if (options.signal?.aborted) {
      const error = new Error("Model generation was cancelled.");
      error.name = "AbortError";
      throw error;
    }
    const selection = await this.resolve({
      task: request.task,
      allowHosted: options.allowHosted === true,
      preferredExecution: options.preferredExecution || ["local"],
      context: options.context || {},
      independenceMode: options.independenceMode === true,
      availabilityTimeoutMs: options.availabilityTimeoutMs ?? 10_000
    });
    if (options.signal?.aborted) {
      const cancelled = new Error("Model generation was cancelled.");
      cancelled.name = "AbortError";
      throw cancelled;
    }
    if (!selection.available) {
      const error = new Error(selection.reason);
      error.code = "MODEL_RUNTIME_UNAVAILABLE";
      error.diagnostics = selection.diagnostics;
      throw error;
    }

    const controller = new AbortController();
    let timeoutError;
    const deadline = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => {
        timeoutError = controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new Error("Model generation was cancelled.");
        reject(timeoutError);
      }, { once: true });
    });
    const parentSignal = options.signal;
    const abortFromParent = () => controller.abort(parentSignal.reason);
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    if (parentSignal?.aborted) abortFromParent();
    const timeout = setTimeout(() => {
      const error = new Error("Model generation timed out.");
      error.name = "TimeoutError";
      controller.abort(error);
    }, timeoutMs);
    const generation = Promise.resolve().then(() =>
      selection.adapter.generate(request, { ...options, maxOutputTokens, signal: controller.signal })
    );
    try {
      const result = await Promise.race([generation, deadline]);
      if (!result || typeof result.text !== "string" || result.text.length > 1_000_000 ||
          (result.model !== undefined &&
           (typeof result.model !== "string" || !result.model.trim() || result.model.length > 128))) {
        throw new TypeError(`Model adapter ${selection.adapterId} returned an invalid result.`);
      }
      return {
        text: result.text,
        model: typeof result.model === "string" ? result.model : selection.adapterId,
        execution: selection.execution,
        adapterId: selection.adapterId
      };
    } catch (error) {
      if (parentSignal?.aborted && error?.name !== "AbortError") {
        const cancelled = new Error("Model generation was cancelled.");
        cancelled.name = "AbortError";
        throw cancelled;
      }
      if (timeoutError) {
        const timedOut = new Error("Model generation exceeded its time limit.");
        timedOut.name = "TimeoutError";
        timedOut.code = "MODEL_GENERATION_TIMEOUT";
        throw timedOut;
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      parentSignal?.removeEventListener("abort", abortFromParent);
    }
  }
}
