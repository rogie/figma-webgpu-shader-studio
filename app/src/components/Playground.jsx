import { lazy, Suspense, useEffect, useRef, useState } from "react";
import "../chat.css";

const TABS = [
  { id: "composer", label: "Composer", Example: lazy(() => import("./ChatComposerPlayground.jsx")) },
  { id: "threads", label: "Threads", Example: lazy(() => import("./ChatThreadsPlayground.jsx")) },
  {
    id: "thread-stack",
    label: "Thread stack",
    Example: lazy(() => import("./ChatThreadsPlayground.jsx").then(({ ChatThreadStackPlayground }) => ({
      default: ChatThreadStackPlayground,
    }))),
  },
  { id: "streaming-code", label: "Streaming code", Example: lazy(() => import("./StreamingCodeBlockPlayground.jsx")) },
  { id: "pasted-text", label: "Pasted text", Example: lazy(() => import("./PastedTextPlayground.jsx")) },
  { id: "toasts", label: "Toasts", Example: lazy(() => import("./ToastPlayground.jsx")) },
  { id: "fill-upload", label: "Fill upload", Example: lazy(() => import("./FillUploadPlayground.jsx")) },
  { id: "canvas-controls", label: "Canvas controls", Example: lazy(() => import("./CanvasControlsPlayground.jsx")) },
];
const DEFAULT_TAB = TABS[0].id;

function tabFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("tab") ?? params.get("playground");
  return TABS.find((tab) => tab.id === id)?.id ?? DEFAULT_TAB;
}

function playgroundUrl(tab) {
  const url = new URL(window.location.href);
  url.pathname = "/playground";
  url.searchParams.delete("playground");
  if (tab === DEFAULT_TAB) url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  return url;
}

export default function Playground() {
  const [selected, setSelected] = useState(tabFromLocation);
  const tabsRef = useRef(null);
  const pageRef = useRef(null);

  useEffect(() => {
    const tabs = tabsRef.current;
    const select = (id) => {
      setSelected(id);
      pageRef.current.scrollTop = 0;
    };
    const syncFromLocation = () => {
      const id = tabFromLocation();
      const url = playgroundUrl(id);
      if (url.href !== window.location.href) window.history.replaceState(null, "", url);
      select(id);
    };
    const changeTab = (event) => {
      if (event.target !== tabs) return;
      const id = event.detail;
      if (!TABS.some((tab) => tab.id === id) || id === tabFromLocation()) return;
      window.history.pushState(null, "", playgroundUrl(id));
      select(id);
    };

    syncFromLocation();
    tabs.addEventListener("change", changeTab);
    window.addEventListener("popstate", syncFromLocation);
    return () => {
      tabs.removeEventListener("change", changeTab);
      window.removeEventListener("popstate", syncFromLocation);
    };
  }, []);

  return (
    <main ref={pageRef} className="shader-viewer streaming-code-playground">
      <header className="streaming-code-playground-heading">
        <h1>Playground</h1>
      </header>
      <fig-tabs ref={tabsRef} class="playground-tabs" name="playground" value={selected} aria-label="Playgrounds">
        {TABS.map(({ id, label }) => (
          <fig-tab key={id} id={`playground-tab-${id}`} value={id} aria-controls={`playground-panel-${id}`}>
            {label}
          </fig-tab>
        ))}
      </fig-tabs>
      {TABS.map(({ id, Example }) => (
        <section
          key={id}
          id={`playground-panel-${id}`}
          className="playground-tab-panel"
          role="tabpanel"
          aria-labelledby={`playground-tab-${id}`}
          hidden={selected !== id}
        >
          {selected === id && (
            <Suspense fallback={<p role="status">Loading playground…</p>}>
              <Example />
            </Suspense>
          )}
        </section>
      ))}
    </main>
  );
}
