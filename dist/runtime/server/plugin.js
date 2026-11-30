import { definePlugin } from "nitro";
import { getRequestHeader, getRequestURL, useRuntimeConfig } from "nuxt/server";
import { createCachePolicy, resolveCacheControl } from "../cache-policy.js";
let compiled;
function policyOf(options) {
  if (compiled?.options !== options) {
    compiled = { options, policy: createCachePolicy(options) };
  }
  return compiled.policy;
}
function setHeader(headers, name, value) {
  try {
    headers.set(name, value);
  } catch {
  }
}
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook("request", (event) => {
    const config = useRuntimeConfig();
    const buildId = typeof config.app.buildId === "string" ? config.app.buildId : "";
    if (!buildId) {
      return;
    }
    const { buildIdHeader } = config.public.staleDeployGuard;
    const { res } = event;
    res.headers.set(buildIdHeader, buildId);
    res.errHeaders?.set(buildIdHeader, buildId);
  });
  nitroApp.hooks.hook("response", (response, event) => {
    const options = useRuntimeConfig().public.staleDeployGuard;
    const { pathname } = getRequestURL(event);
    const { headers } = response;
    if (pathname === options.serviceWorkerPath) {
      setHeader(headers, "Service-Worker-Allowed", "/");
    }
    const cacheControl = resolveCacheControl({
      kind: policyOf(options)(pathname),
      status: response.status,
      hasCacheControl: headers.has("cache-control"),
      acceptsHtml: (getRequestHeader(event, "accept") ?? "").includes("text/html")
    });
    if (cacheControl !== void 0) {
      setHeader(headers, "Cache-Control", cacheControl);
    }
  });
});
