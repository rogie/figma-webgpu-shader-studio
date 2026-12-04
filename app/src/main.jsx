import { parseAppRoute } from "./lib/appRoutes.js";
import { readPresentSessionId } from "./lib/presentWindow.js";
import { isUuid } from "./lib/profileHandles.js";
import { warmPreviewAdapter } from "./runtime/previewAdapter.js";
import { preloadSampleImage } from "./runtime/sample.js";

const basePath = new URL(import.meta.env.BASE_URL, window.location.origin)
  .pathname;
const route = parseAppRoute(window.location.pathname, basePath);
const presentSessionId = readPresentSessionId();

if ((route.view || route.embed) && isUuid(route.id) && !presentSessionId) {
  import("./shared-preview/page.js").then(({ renderSharedPreview }) =>
    renderSharedPreview(route)
  );
} else {
  const app = import("./mainApp.jsx");
  if (route.id && !route.view && !route.embed) {
    warmPreviewAdapter();
    void app.then(preloadSampleImage);
  }
}
