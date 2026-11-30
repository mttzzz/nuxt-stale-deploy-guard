import { useRuntimeConfig } from "nuxt/server";
import { resolveOriginRewrite, rewriteHtmlToOrigin } from "../origin-fallback.js";
import { hasRetryMarker } from "../retry-marker.js";
export default (({ hooks }) => {
  hooks.hook("render:document", (document, { event }) => {
    if (!hasRetryMarker(event.url.search)) {
      return;
    }
    const rule = resolveOriginRewrite(useRuntimeConfig().app);
    if (rule) {
      document.html = rewriteHtmlToOrigin(document.html, rule);
    }
  });
});
