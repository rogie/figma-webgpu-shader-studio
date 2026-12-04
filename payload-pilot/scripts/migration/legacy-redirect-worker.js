const studioOrigin = "__STUDIO_ORIGIN__";
const redirectStatus = Number("__REDIRECT_STATUS__");
const backupPaths = new Set(["/browser-backup", "/browser-backup.html", "/browser-backup.js"]);
const oauthParameters = [
  "code", "state", "access_token", "refresh_token", "provider_token", "provider_refresh_token",
];

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("The legacy Shader Studio is read-only.", {
        status: 405, headers: { Allow: "GET, HEAD" },
      });
    }
    if (backupPaths.has(url.pathname)) return env.ASSETS.fetch(request);
    if (url.pathname.startsWith("/api/") || /^\/(figma|github)\/oauth\//.test(url.pathname)) {
      return new Response("This legacy endpoint has retired.", { status: 410 });
    }
    if (url.origin === studioOrigin) return new Response("The legacy redirect target is invalid.", { status: 500 });

    const destination = new URL(studioOrigin);
    destination.pathname = url.pathname === "/studio" ? "/studio/" :
      url.pathname.startsWith("/studio/") ? url.pathname : `/studio${url.pathname}`;
    for (const key of oauthParameters) url.searchParams.delete(key);
    destination.search = url.search;
    // The legacy Supabase callback could leave auth tokens in the fragment.
    destination.hash = "#";
    return new Response(null, {
      status: redirectStatus,
      headers: { Location: destination.href, ...(redirectStatus === 302 ? { "Cache-Control": "no-store" } : {}) },
    });
  },
};
