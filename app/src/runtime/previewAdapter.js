let pendingAdapter;

async function requestAdapter() {
  const gpu = globalThis.navigator?.gpu;
  if (!gpu) return null;
  let adapter;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  } catch {
    // Older implementations may reject the preference option.
  }
  return adapter || gpu.requestAdapter();
}

export function warmPreviewAdapter() {
  pendingAdapter ??= requestAdapter().catch(() => null);
}

export async function acquirePreviewAdapter() {
  const pending = pendingAdapter;
  // An adapter can be consumed by requestDevice. Give it to one host only.
  pendingAdapter = undefined;
  return (await pending) || requestAdapter();
}
