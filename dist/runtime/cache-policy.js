export const NO_STORE_HTML = "no-cache, no-store, must-revalidate";
const CACHE_CONTROL = {
  html: "no-cache, must-revalidate",
  immutable: "public, max-age=31536000, immutable",
  api: "no-store",
  serviceWorker: NO_STORE_HTML
};
const RANK_DEEP = 1;
const RANK_SINGLE = 2;
const RANK_LITERAL = 3;
const RANK_END = 4;
const REGEXP_SPECIAL = /[.+?^${}()|[\]\\]/gu;
function compileRule(kind, pattern) {
  const rank = [];
  let source = "";
  for (const segment of pattern.split("/")) {
    if (segment === "") {
      continue;
    }
    if (segment === "**") {
      rank.push(RANK_DEEP);
      source += "(?:/.*)?";
    } else if (segment === "*" || segment.startsWith(":")) {
      rank.push(RANK_SINGLE);
      source += "/[^/]+";
    } else if (segment.includes("*")) {
      rank.push(RANK_SINGLE);
      source += `/${segment.replaceAll(REGEXP_SPECIAL, String.raw`\$&`).replaceAll("*", "[^/]*")}`;
    } else {
      rank.push(RANK_LITERAL);
      source += `/${segment.replaceAll(REGEXP_SPECIAL, String.raw`\$&`)}`;
    }
  }
  return { kind, test: new RegExp(`^${source || "/"}$`, "u"), rank };
}
function compareRank(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const difference = (left[index] ?? RANK_END) - (right[index] ?? RANK_END);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}
export function createCachePolicy(paths) {
  const rules = [
    ...paths.htmlPaths.map((pattern) => compileRule("html", pattern)),
    ...paths.immutablePaths.map((pattern) => compileRule("immutable", pattern)),
    ...paths.apiPaths.map((pattern) => compileRule("api", pattern)),
    compileRule("serviceWorker", paths.serviceWorkerPath)
  ];
  return (pathname) => {
    let best;
    for (const rule of rules) {
      if (rule.test.test(pathname) && (best === void 0 || compareRank(rule.rank, best.rank) >= 0)) {
        best = rule;
      }
    }
    return best?.kind;
  };
}
export function resolveCacheControl({ kind, status, hasCacheControl, acceptsHtml }) {
  if (acceptsHtml) {
    return NO_STORE_HTML;
  }
  if (kind === void 0 || hasCacheControl || status >= 400) {
    return void 0;
  }
  return CACHE_CONTROL[kind];
}
