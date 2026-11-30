import { definePlugin } from "nitro";
import { getRequestHeader, getRequestURL, useRuntimeConfig } from "nuxt/server";
const NO_STORE_HTML = "no-cache, no-store, must-revalidate";
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook("response", (response, event) => {
    const config = useRuntimeConfig();
    const opts = config.public.staleDeployGuard;
    const buildId = typeof config.app.buildId === "string" ? config.app.buildId : "";
    const { headers } = response;
    if (buildId) {
      headers.set(opts.buildIdHeader, buildId);
    }
    const { pathname } = getRequestURL(event);
    const accept = getRequestHeader(event, "accept") ?? "";
    if (pathname === opts.serviceWorkerPath || accept.includes("text/html")) {
      headers.set("Cache-Control", NO_STORE_HTML);
    }
    if (pathname === opts.serviceWorkerPath) {
      headers.set("Service-Worker-Allowed", "/");
    }
  });
});
