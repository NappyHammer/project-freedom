/**
 * Provider- and platform-neutral asynchronous memory contract.
 *
 * Adapters store opaque JSON strings; this layer owns namespacing, validation,
 * serialization limits, and corruption behavior. Platform adapters may be
 * backed by browser storage, iOS persistence, or a user-owned database.
 */
const KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const DEFAULT_MAX_BYTES = 1024 * 1024;

function byteLength(value) {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length;
  return unescape(encodeURIComponent(value)).length;
}

export class MemoryStore {
  constructor({ adapter, namespace = "project-freedom", maxBytes = DEFAULT_MAX_BYTES } = {}) {
    if (!adapter || !["getItem", "setItem", "removeItem", "listKeys"].every(name => typeof adapter[name] === "function")) {
      throw new TypeError("MemoryStore requires an adapter with getItem, setItem, removeItem, and listKeys.");
    }
    if (typeof namespace !== "string" || !KEY_PATTERN.test(namespace)) {
      throw new TypeError("MemoryStore namespace must be a stable lowercase identifier.");
    }
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 10 * 1024 * 1024) {
      throw new TypeError("MemoryStore maxBytes must be between 1 byte and 10 MB.");
    }
    this.adapter = adapter;
    this.namespace = namespace;
    this.maxBytes = maxBytes;
    this.prefix = namespace + ":";
  }

  #key(key) {
    if (typeof key !== "string" || !KEY_PATTERN.test(key)) {
      throw new TypeError("Memory keys must be stable lowercase identifiers.");
    }
    return this.prefix + key;
  }

  async get(key, fallback = null) {
    const raw = await this.adapter.getItem(this.#key(key));
    if (raw === null || raw === undefined) return fallback;
    if (typeof raw !== "string") throw new TypeError("Memory adapter returned a non-string value.");
    try {
      return JSON.parse(raw);
    } catch {
      const error = new Error("Stored memory is corrupt and was left unchanged.");
      error.code = "MEMORY_CORRUPT";
      throw error;
    }
  }

  async set(key, value) {
    const storageKey = this.#key(key);
    const existing = await this.adapter.getItem(storageKey);
    if (existing !== null && existing !== undefined) {
      try { JSON.parse(existing); }
      catch {
        const error = new Error("Stored memory is corrupt and must be explicitly deleted before replacement.");
        error.code = "MEMORY_CORRUPT";
        throw error;
      }
    }
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Memory values must be JSON-serializable.");
    if (byteLength(serialized) > this.maxBytes) {
      const error = new RangeError("Memory value exceeds the configured size limit.");
      error.code = "MEMORY_TOO_LARGE";
      throw error;
    }
    await this.adapter.setItem(storageKey, serialized);
    return value;
  }

  async delete(key) {
    await this.adapter.removeItem(this.#key(key));
  }

  async list() {
    const keys = await this.adapter.listKeys(this.prefix);
    return keys.filter(key => typeof key === "string" && key.startsWith(this.prefix))
      .map(key => key.slice(this.prefix.length))
      .filter(key => KEY_PATTERN.test(key))
      .sort();
  }

  async search(query, {
    limit = 5,
    maxKeys = 100,
    maxChars = 1200,
    maxValueBytes = 64 * 1024
  } = {}) {
    if (typeof query !== "string" || !query.trim() || query.length > 512) {
      throw new TypeError("Memory search requires a non-empty query of at most 512 characters.");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 20 ||
        !Number.isInteger(maxKeys) || maxKeys < 1 || maxKeys > 1000 ||
        !Number.isInteger(maxChars) || maxChars < 100 || maxChars > 10000 ||
        !Number.isInteger(maxValueBytes) || maxValueBytes < 1 || maxValueBytes > this.maxBytes) {
      throw new TypeError("Memory search limits are outside the supported range.");
    }
    const terms = [...new Set(query.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])].slice(0, 24);
    if (!terms.length) return [];

    const flatten = value => {
      const parts = [];
      let remaining = maxChars;
      const append = item => {
        if (remaining <= 0) return;
        const chunk = String(item).slice(0, remaining);
        parts.push(chunk);
        remaining -= chunk.length + 1;
      };
      const visit = (item, depth = 0) => {
        if (remaining <= 0 || depth > 4 || item === null || item === undefined) return;
        if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
          append(item);
        } else if (Array.isArray(item)) {
          for (const child of item.slice(0, 20)) visit(child, depth + 1);
        } else if (typeof item === "object") {
          for (const [key, child] of Object.entries(item).slice(0, 30)) {
            if (["__proto__", "prototype", "constructor"].includes(key)) continue;
            append(key);
            visit(child, depth + 1);
          }
        }
      };
      visit(value);
      return parts.join(" ").slice(0, maxChars);
    };

    const results = [];
    const keys = (await this.list()).slice(0, maxKeys);
    for (const key of keys) {
      const raw = await this.adapter.getItem(this.#key(key));
      if (typeof raw !== "string" || byteLength(raw) > maxValueBytes) continue;
      let value;
      try { value = JSON.parse(raw); } catch { continue; }
      const snippet = flatten(value);
      const searchable = (key + " " + snippet).toLocaleLowerCase();
      const score = terms.reduce((total, term) => total + (searchable.includes(term) ? 1 : 0), 0);
      if (score > 0) results.push({ key, score, snippet });
    }
    return results.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key)).slice(0, limit);
  }

  async clear() {
    const keys = await this.list();
    await Promise.all(keys.map(key => this.delete(key)));
    return keys.length;
  }
}

/** Create an adapter for Web Storage without making it part of the core. */
export function createWebStorageMemoryAdapter(storage) {
  if (!storage || typeof storage.getItem !== "function" ||
      typeof storage.setItem !== "function" || typeof storage.removeItem !== "function") {
    throw new TypeError("A Web Storage-compatible object is required.");
  }
  return {
    async getItem(key) { return storage.getItem(key); },
    async setItem(key, value) { storage.setItem(key, value); },
    async removeItem(key) { storage.removeItem(key); },
    async listKeys(prefix) {
      const keys = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (typeof key === "string" && key.startsWith(prefix)) keys.push(key);
      }
      return keys;
    }
  };
}
