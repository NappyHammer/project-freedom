/**
 * Guards asynchronous UI work against account/session changes.
 * A result or error from an obsolete session is discarded instead of being
 * applied to the current account's interface.
 */
export function createSessionEpoch() {
  let currentEpoch = 0;
  const isCurrent = epoch => Number.isSafeInteger(epoch) && epoch === currentEpoch;

  return Object.freeze({
    capture() {
      return currentEpoch;
    },
    advance() {
      currentEpoch += 1;
      return currentEpoch;
    },
    isCurrent,
    async run(epoch, operation) {
      if (!isCurrent(epoch)) return { current: false };
      if (typeof operation !== "function") throw new TypeError("A session operation is required.");
      try {
        const value = await operation();
        return isCurrent(epoch) ? { current: true, value } : { current: false };
      } catch (error) {
        if (!isCurrent(epoch)) return { current: false };
        throw error;
      }
    }
  });
}
