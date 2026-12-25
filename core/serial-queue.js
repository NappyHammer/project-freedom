/**
 * Serialize local persistence mutations so a clear operation can wait for
 * every earlier write and prevent later writes from overtaking it.
 */
export function createSerialQueue() {
  let tail = Promise.resolve();
  return Object.freeze({
    run(operation) {
      if (typeof operation !== "function") {
        throw new TypeError("A queued operation must be a function.");
      }
      const result = tail.then(operation, operation);
      tail = result.catch(() => {});
      return result;
    },
    idle() {
      return tail;
    }
  });
}
