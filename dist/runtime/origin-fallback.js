const DEFAULT_BUILD_ASSETS_DIR = "/_nuxt/";
function stringOr(value, fallback) {
  return typeof value === "string" && value ? value : fallback;
}
function assetsPrefix(base, buildAssetsDir) {
  const root = base.replace(/\/+$/u, "");
  const dir = buildAssetsDir.replaceAll(/^\/+|\/+$/gu, "");
  return dir ? `${root}/${dir}/` : `${root}/`;
}
export function resolveOriginRewrite(app) {
  const cdnURL = stringOr(app.cdnURL, "");
  if (!cdnURL) {
    return void 0;
  }
  const buildAssetsDir = stringOr(app.buildAssetsDir, DEFAULT_BUILD_ASSETS_DIR);
  const fromPrefix = assetsPrefix(cdnURL, buildAssetsDir);
  const toPrefix = assetsPrefix(stringOr(app.baseURL, "/"), buildAssetsDir);
  if (fromPrefix === toPrefix) {
    return void 0;
  }
  return { fromPrefix, toPrefix, cdnURL };
}
function cdnConfigField(cdnURL) {
  const literal = JSON.stringify(cdnURL).slice(1, -1).replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
  return new RegExp(`(\\bcdnURL:)"${literal}"`, "gu");
}
export function rewriteHtmlToOrigin(html, rule) {
  return html.replaceAll(rule.fromPrefix, () => rule.toPrefix).replaceAll(cdnConfigField(rule.cdnURL), (_match, key) => `${key}""`);
}
export function isHtmlResponse(headers) {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === "content-type") {
      return typeof value === "string" && /^text\/html\b/iu.test(value);
    }
  }
  return false;
}
