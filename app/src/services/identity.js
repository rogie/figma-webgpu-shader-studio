const sessionPath = "/api/identity";

async function readSession(method, signal) {
  const response = await fetch(sessionPath, { method, signal, cache: "no-store" });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    throw new Error(payload?.error || "Shader Studio sign-in is unavailable.");
  }
  return payload;
}

export function getStudioSession(signal) {
  return readSession("GET", signal);
}

export function signOutStudio() {
  return readSession("DELETE");
}

export async function beginStudioOAuth(provider, options = {}) {
  const params = new URLSearchParams({
    provider,
    intent: options.intent === "connect" ? "connect" : "signin",
    returnTo: options.returnUrl || window.location.pathname + window.location.search + window.location.hash,
  });
  window.location.assign(`${sessionPath}/oauth?${params}`);
}
