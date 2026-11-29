import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import FigmaOAuthCallback from "./components/FigmaOAuthCallback.jsx";
import { AuthProvider } from "./contexts/AuthContext.jsx";
import { isFigmaOAuthCallback } from "./services/figmaShaders.js";
import "@rogieking/figui3/fig.css";
import "@rogieking/figui3/fig.js";
import "@rogieking/figui3-extended/fig-editor.css";
import "@rogieking/figui3-extended/fig-editor.js";
import "@rogieking/figui3-extended/fig-lab.css";
import "@rogieking/figui3-extended/fig-lab.js";
import { installCanvasHandlePopupGuard } from "./lib/canvasHandlePopupGuard.js";
import "./app.css";

installCanvasHandlePopupGuard();

const showPlayground = import.meta.env.DEV && (
  /^\/playground\/?$/.test(window.location.pathname) ||
  (window.location.pathname === "/" && new URLSearchParams(window.location.search).has("playground"))
);
const Playground = showPlayground
  ? lazy(() => import("./components/Playground.jsx"))
  : null;
const Agentation = import.meta.env.DEV
  ? lazy(() =>
      import("agentation").then((mod) => ({ default: mod.Agentation }))
    )
  : null;

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <>
      {Playground ? (
        <Suspense fallback={null}>
          <Playground />
        </Suspense>
      ) : (
        <AuthProvider>
          {isFigmaOAuthCallback() ? <FigmaOAuthCallback /> : <App />}
        </AuthProvider>
      )}
      {Agentation ? (
        <Suspense fallback={null}>
          <Agentation />
        </Suspense>
      ) : null}
    </>
  </StrictMode>
);
