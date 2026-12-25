const LEGACY_MEMORY_KEYS = Object.freeze([
  ["freedom-notes-v1", "notes"],
  ["freedom-chat-v1", "chat"]
]);

/**
 * Migrate legacy browser records without overwriting current records.
 * A valid current record wins and makes its legacy duplicate safe to remove.
 * Corrupt records are preserved for recovery instead of being discarded.
 */
export async function migrateLegacyMemory({ storage, memoryStore } = {}) {
  if (!storage || typeof storage.getItem !== "function" || typeof storage.removeItem !== "function") {
    throw new TypeError("Legacy memory migration requires Web Storage access.");
  }
  if (!memoryStore?.adapter || typeof memoryStore.adapter.getItem !== "function" ||
      typeof memoryStore.set !== "function" || typeof memoryStore.prefix !== "string") {
    throw new TypeError("Legacy memory migration requires a compatible MemoryStore.");
  }

  const result = { migrated: [], cleaned: [], preserved: [] };
  for (const [legacyKey, currentKey] of LEGACY_MEMORY_KEYS) {
    const legacyRaw = storage.getItem(legacyKey);
    if (legacyRaw === null || legacyRaw === undefined) continue;
    try {
      const currentRaw = await memoryStore.adapter.getItem(memoryStore.prefix + currentKey);
      if (currentRaw !== null && currentRaw !== undefined) {
        JSON.parse(currentRaw);
        storage.removeItem(legacyKey);
        result.cleaned.push(legacyKey);
        continue;
      }
      const value = JSON.parse(legacyRaw);
      await memoryStore.set(currentKey, value);
      storage.removeItem(legacyKey);
      result.migrated.push(legacyKey);
    } catch (error) {
      result.preserved.push({
        key: legacyKey,
        message: error instanceof Error ? error.message : "Migration failed."
      });
    }
  }
  return result;
}

/** Remove all known legacy copies after the user explicitly clears local data. */
export function clearLegacyMemory(storage) {
  if (!storage || typeof storage.removeItem !== "function") {
    throw new TypeError("Legacy memory cleanup requires Web Storage access.");
  }
  let removed = 0;
  for (const [legacyKey] of LEGACY_MEMORY_KEYS) {
    if (storage.getItem(legacyKey) !== null) removed += 1;
    storage.removeItem(legacyKey);
  }
  return removed;
}
