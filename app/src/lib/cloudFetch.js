const transientStatuses = new Set([408, 429, 502, 503, 504]);

export class CloudRequestError extends Error {
  constructor(message, { status, code, cause } = {}) {
    super(message, { cause });
    this.name = "CloudRequestError";
    this.status = status;
    this.code = code;
  }
}

export async function cloudFetch(input, options = {}, timeout = 30_000) {
  const deadline = AbortSignal.timeout(timeout);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  try {
    return await fetch(input, { cache: "no-store", ...options, signal });
  } catch (error) {
    if (deadline.aborted && !options.signal?.aborted) {
      throw new CloudRequestError("The server took too long to respond. Try again in a moment.", {
        code: "request_timeout",
        cause: error,
      });
    }
    throw error;
  }
}

export async function checkedCloudResponse(response) {
  if (response.ok) return response;
  const body = await response.json().catch(() => null);
  throw new CloudRequestError(
    typeof body?.error === "string" ? body.error :
      body?.error?.message || body?.message || `Cloud request failed (${response.status}).`,
    { status: response.status, code: body?.code || body?.error?.code },
  );
}

export function isTransientCloudWriteError(error) {
  return error?.code === "request_timeout" || error?.name === "AbortError" ||
    transientStatuses.has(error?.status) || /networkerror|failed to fetch|fetch failed/i.test(error?.message || "");
}

export function formatCloudError(error, fallback = "Cloud request failed.") {
  const message = error?.message || (typeof error === "string" ? error : "");
  if (/networkerror|failed to fetch|fetch failed/i.test(message)) {
    return "Could not reach the server. Check your connection and try again.";
  }
  if (error?.name === "AbortError") return "The request was interrupted. Try again in a moment.";
  return message || fallback;
}
