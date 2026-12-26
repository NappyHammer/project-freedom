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

  register(adapter) {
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
      if (typeof adapter.dispose !== "function") {
        return { adapterId: adapter.id, disposed: false };
      }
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
    preferredExecution = ["local", "user-hosted"],
    context = {},
    independenceMode = false
  } = {}) {
    if (typeof task !== "string" || !task.trim()) {
      throw new TypeError("A model task is required.");
    }
    if (!Array.isArray(preferredExecution) ||
        preferredExecution.some(kind => !EXECUTION_KINDS.has(kind))) {
      throw new TypeError("preferredExecution contains an unsupported execution kind.");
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
        try {
          readiness = await adapter.checkAvailability(context);
        } catch (error) {
          diagnostics.push({ adapterId: adapter.id, available: false,
            reason: error instanceof Error ? error.message : "Availability check failed." });
          continue;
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
          : "No local or user-hosted model adapter is ready. Hosted inference was not enabled.",
      diagnostics
    };
  }

  async generate(request, options = {}) {
    if (!request || typeof request.task !== "string" ||
        typeof request.prompt !== "string" || !request.prompt.trim()) {
      throw new TypeError("A model request requires a task and non-empty prompt.");
    }
    const selection = await this.resolve({
      task: request.task,
      allowHosted: options.allowHosted === true,
      preferredExecution: options.preferredExecution || ["local", "user-hosted"],
      context: options.context || {},
      independenceMode: options.independenceMode === true
    });
    if (!selection.available) {
      const error = new Error(selection.reason);
      error.code = "MODEL_RUNTIME_UNAVAILABLE";
      error.diagnostics = selection.diagnostics;
      throw error;
    }

    const result = await selection.adapter.generate(request, options);
    if (!result || typeof result.text !== "string") {
      throw new TypeError(`Model adapter ${selection.adapterId} returned an invalid result.`);
    }
    return {
      text: result.text,
      model: typeof result.model === "string" ? result.model : selection.adapterId,
      execution: selection.execution,
      adapterId: selection.adapterId
    };
  }
}
