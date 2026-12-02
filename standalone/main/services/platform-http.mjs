export async function jsonRequest(url, { timeoutMs = 20000, ...options } = {}, label = "Platform") {
  let response;
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    response = await fetch(url, {
      redirect: "error",
      ...options,
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch {
    if (options.signal?.aborted) throw Object.assign(new Error("Request cancelled."), { code: "CANCELLED" });
    throw Object.assign(new Error(`Cannot reach ${label}. Check your connection and retry.`), { code: "NETWORK" });
  }
  let body;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok || !body) {
    const code =
      response.status === 401 ? "SESSION_EXPIRED" : response.status === 429 ? "RATE_LIMIT" : "PLATFORM_ERROR";
    const message =
      code === "SESSION_EXPIRED"
        ? `Reconnect your ${label} account.`
        : code === "RATE_LIMIT"
          ? `${label} is limiting requests. Please wait before retrying.`
          : `${label} request failed (${response.status}).`;
    throw Object.assign(new Error(message), {
      code,
      status: response.status,
      oauthError: body?.error || body?.message,
    });
  }
  return body;
}

export function withRequestSignal(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () =>
      reject(
        Object.assign(new Error("Live status refresh timed out. Try opening the group again."), { code: "TIMEOUT" }),
      );
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

export const postForm = (url, values, label, options = {}) =>
  jsonRequest(
    url,
    {
      ...options,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined && value !== "")),
    },
    label,
  );

export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Sign-in cancelled."));
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("Sign-in cancelled."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
