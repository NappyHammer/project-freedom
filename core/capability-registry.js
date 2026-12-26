/**
 * Platform-neutral capability registry for Project Freedom.
 *
 * Capabilities describe what the assistant can do; model adapters describe
 * which model performs inference. A capability may use one or more model
 * adapters internally, but orchestration never depends on a platform API.
 */

const EXECUTION_KINDS = new Set(["local", "user-hosted", "hosted"]);

function validId(value) {
  return typeof value === "string" && /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(value);
}

function validateCapability(capability) {
  if (!capability || typeof capability !== "object" || !validId(capability.id)) {
    throw new TypeError("A capability requires a stable lowercase id.");
  }
  if (typeof capability.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][a-z0-9.-]+)?$/i.test(capability.version)) {
    throw new TypeError(`Capability ${capability.id} requires a semantic version.`);
  }
  if (!EXECUTION_KINDS.has(capability.execution)) {
    throw new TypeError(`Unsupported execution kind for capability ${capability.id}.`);
  }
  if (!Array.isArray(capability.tasks) || !capability.tasks.length ||
      capability.tasks.some(task => typeof task !== "string" || !task.trim())) {
    throw new TypeError(`Capability ${capability.id} must declare supported tasks.`);
  }
  if (!Array.isArray(capability.permissions) ||
      capability.permissions.some(permission => typeof permission !== "string" || !validId(permission))) {
    throw new TypeError(`Capability ${capability.id} must declare valid permission identifiers.`);
  }
  if (typeof capability.checkAvailability !== "function" ||
      typeof capability.execute !== "function") {
    throw new TypeError(`Capability ${capability.id} must implement checkAvailability and execute.`);
  }
  if (capability.owner !== undefined &&
      !["project-freedom", "third-party"].includes(capability.owner)) {
    throw new TypeError(`Capability ${capability.id} has an invalid owner.`);
  }
  if (capability.inputHint !== undefined &&
      (typeof capability.inputHint !== "string" || capability.inputHint.length > 1200)) {
    throw new TypeError(`Capability ${capability.id} has an invalid input hint.`);
  }
  if (capability.validateOutput !== undefined && typeof capability.validateOutput !== "function") {
    throw new TypeError(`Capability ${capability.id} has an invalid output validator.`);
  }
}

/**
 * Registry for capability modules. Registration does not make a capability
 * available: readiness and explicit permission grants are checked per call.
 */
export class CapabilityRegistry {
  #capabilities = new Map();
  #independenceMode = false;
  #sealed = false;

  constructor({ independenceMode = false } = {}) {
    if (typeof independenceMode !== "boolean") {
      throw new TypeError("CapabilityRegistry independenceMode must be boolean.");
    }
    this.#independenceMode = independenceMode;
  }

  register(capability) {
    if (this.#sealed) throw new Error("Capability registry is sealed.");
    validateCapability(capability);
    if (this.#capabilities.has(capability.id)) {
      throw new Error(`Capability already registered: ${capability.id}`);
    }
    this.#capabilities.set(capability.id, Object.freeze({
      ...capability,
      tasks: Object.freeze([...capability.tasks]),
      permissions: Object.freeze([...new Set(capability.permissions)])
    }));
    return this;
  }

  seal() {
    this.#sealed = true;
    return this;
  }

  list() {
    return [...this.#capabilities.values()].map(capability => ({
      id: capability.id,
      version: capability.version,
      execution: capability.execution,
      owner: capability.owner || "third-party",
      tasks: [...capability.tasks],
      permissions: [...capability.permissions],
      description: typeof capability.description === "string" ? capability.description : "",
      inputHint: typeof capability.inputHint === "string" ? capability.inputHint : ""
    }));
  }

  async check({ id, task, context = {} } = {}) {
    const capability = this.#capabilities.get(id);
    if (!capability) return { available: false, reason: "Capability is not registered.", capabilityId: id || null };
    if (task && !capability.tasks.includes(task)) {
      return { available: false, reason: "Capability does not support this task.", capabilityId: id };
    }
    const granted = new Set(Array.isArray(context.grantedPermissions) ? context.grantedPermissions : []);
    const missingPermissions = capability.permissions.filter(permission => !granted.has(permission));
    if (missingPermissions.length) {
      return { available: false, reason: "Required permissions have not been granted.", missingPermissions, capabilityId: id };
    }
    if (this.#independenceMode &&
        (capability.execution !== "local" || (capability.owner || "third-party") !== "project-freedom")) {
      return {
        available: false,
        reason: "Strict independence mode permits only Project Freedom-owned local capabilities.",
        capabilityId: id
      };
    }
    try {
      const readiness = await capability.checkAvailability(context);
      if (readiness === true || readiness?.available === true) {
        return { available: true, capabilityId: id, execution: capability.execution };
      }
      return {
        available: false,
        reason: typeof readiness?.reason === "string" && readiness.reason
          ? readiness.reason : "Capability is not ready.",
        capabilityId: id
      };
    } catch (error) {
      return {
        available: false,
        reason: error instanceof Error ? error.message : "Capability readiness check failed.",
        capabilityId: id
      };
    }
  }

  async run({ id, task, input, context = {}, signal, onProgress } = {}) {
    const capability = this.#capabilities.get(id);
    if (!capability) throw new Error("Capability is not registered: " + String(id || ""));
    if (typeof task !== "string" || !capability.tasks.includes(task)) {
      throw new Error(`Capability ${id} does not support task ${String(task || "")}.`);
    }
    if (signal?.aborted) {
      const error = new Error("Capability execution was cancelled.");
      error.name = "AbortError";
      throw error;
    }

    const readiness = await this.check({ id, task, context });
    if (!readiness.available) {
      const error = new Error(readiness.reason);
      error.code = "CAPABILITY_UNAVAILABLE";
      error.missingPermissions = readiness.missingPermissions || [];
      throw error;
    }
    if (signal?.aborted) {
      const error = new Error("Capability execution was cancelled.");
      error.name = "AbortError";
      throw error;
    }

    const reportProgress = typeof onProgress === "function"
      ? value => {
          if (value && typeof value === "object") {
            const progress = Number(value.progress);
            onProgress({
              progress: Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : null,
              message: typeof value.message === "string" ? value.message.slice(0, 240) : ""
            });
          }
        }
      : undefined;

    const output = await capability.execute(input, {
      context,
      signal,
      onProgress: reportProgress
    });
    if (signal?.aborted) {
      const error = new Error("Capability execution was cancelled.");
      error.name = "AbortError";
      throw error;
    }
    if (capability.validateOutput && capability.validateOutput(output) !== true) {
      throw new TypeError(`Capability ${id} returned an invalid output.`);
    }
    return {
      capabilityId: id,
      version: capability.version,
      execution: capability.execution,
      output
    };
  }
}
