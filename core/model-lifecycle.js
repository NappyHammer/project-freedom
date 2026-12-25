/**
 * Bounded teardown for browser-local model engines.
 *
 * A wedged GPU worker must not make the model permanently impossible to
 * unload. The worker is always terminated, even if the engine's graceful
 * unload rejects or never settles.
 */
export async function unloadModelAndTerminate({ engine, worker, timeoutMs = 8000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
    throw new TypeError("Model unload timeout must be a positive number.");
  }

  let timer = null;
  let timedOut = false;
  let error = null;
  try {
    if (engine && typeof engine.unload === "function") {
      await Promise.race([
        Promise.resolve().then(() => engine.unload()),
        new Promise(resolve => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, timeoutMs);
        })
      ]);
    }
  } catch (caught) {
    error = caught instanceof Error ? caught : new Error("Model unload failed.");
  } finally {
    if (timer !== null) clearTimeout(timer);
    try {
      worker?.terminate?.();
    } catch (caught) {
      if (!error) error = caught instanceof Error ? caught : new Error("Model worker termination failed.");
    }
  }

  return { timedOut, error };
}
