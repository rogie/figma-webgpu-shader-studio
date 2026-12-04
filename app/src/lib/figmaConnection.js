let connected = false;
const listeners = new Set();

export function isFigmaConnected() {
  return connected;
}

export function setFigmaConnected(value) {
  const next = Boolean(value);
  if (next === connected) return;
  connected = next;
  for (const listener of listeners) listener();
}

export function subscribeFigmaConnection(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
