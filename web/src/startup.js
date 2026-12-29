import { api } from "./api.js";

const retryDelays = [3000, 8000, 15000, 30000];

export function isTemporaryStartupError(error) {
  // A cross-origin gateway response without CORS headers is a fetch TypeError.
  return (
    error instanceof TypeError ||
    error.code === "REQUEST_TIMEOUT" ||
    error.status === 429 ||
    (error.status >= 500 && error.status < 600)
  );
}

function waitForRetry(delay, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, delay);
    signal.addEventListener("abort", abort, { once: true });
  });
}

// Only used to load the first planner screen. User actions use the normal API.
export async function loadWithStartupRetry(load, { signal, onRetry }) {
  let attempt = 0;
  while (true) {
    signal.throwIfAborted();
    try {
      if (attempt > 0) {
        const health = await api("/health", { authToken: null, signal });
        if (health?.ok !== true)
          throw Object.assign(new Error("서버를 준비하고 있어요."), {
            status: 503,
          });
      }
      return await load();
    } catch (error) {
      signal.throwIfAborted();
      if (!isTemporaryStartupError(error) || attempt === retryDelays.length)
        throw error;
      onRetry();
      await waitForRetry(retryDelays[attempt], signal);
      attempt++;
    }
  }
}
