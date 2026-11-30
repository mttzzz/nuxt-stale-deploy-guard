import { getHeader, getRequestURL, setHeader } from "h3";
import { defineNitroPlugin, useRuntimeConfig } from "nitropack/runtime";
import { isHtmlResponse, resolveOriginRewrite, rewriteHtmlToOrigin } from "../origin-fallback.js";
import { hasRetryMarker } from "../retry-marker.js";
const NO_STORE_HTML = "no-cache, no-store, must-revalidate";
function applyHeaders(event) {
  const config = useRuntimeConfig(event);
  const opts = config.public.staleDeployGuard;
  const buildId = typeof config.app.buildId === "string" ? config.app.buildId : "";
  if (buildId) {
    setHeader(event, opts.buildIdHeader, buildId);
  }
  const { pathname } = getRequestURL(event);
  const accept = getHeader(event, "accept") ?? "";
  if (pathname === opts.serviceWorkerPath || accept.includes("text/html")) {
    setHeader(event, "Cache-Control", NO_STORE_HTML);
  }
  if (pathname === opts.serviceWorkerPath) {
    setHeader(event, "Service-Worker-Allowed", "/");
  }
}
function rewriteRetryDocument(response, event) {
  if (!hasRetryMarker(getRequestURL(event).search)) {
    return;
  }
  if (typeof response.body !== "string" || !isHtmlResponse(response.headers)) {
    return;
  }
  const rule = resolveOriginRewrite(useRuntimeConfig(event).app);
  if (rule) {
    response.body = rewriteHtmlToOrigin(response.body, rule);
  }
}
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook("request", (event) => {
    applyHeaders(event);
  });
  nitroApp.hooks.hook("beforeResponse", (event) => {
    applyHeaders(event);
  });
  nitroApp.hooks.hook("render:response", (response, { event }) => {
    rewriteRetryDocument(response, event);
  });
});
