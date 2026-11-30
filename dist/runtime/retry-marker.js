export const RETRY_MARKER_KEY = "sdg-retry";
const MARKER_PATTERN = new RegExp(`(?:^|[?&])${RETRY_MARKER_KEY}(?:=|&|$)`, "u");
export function hasRetryMarker(search) {
  return MARKER_PATTERN.test(search);
}
export function withRetryMarker(target, kind) {
  const hashAt = target.indexOf("#");
  const base = hashAt === -1 ? target : target.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : target.slice(hashAt);
  const queryAt = base.indexOf("?");
  if (queryAt !== -1 && hasRetryMarker(base.slice(queryAt))) {
    return target;
  }
  let glue = "?";
  if (queryAt !== -1) {
    glue = /[?&]$/u.test(base) ? "" : "&";
  }
  return `${base}${glue}${RETRY_MARKER_KEY}=${kind}${hash}`;
}
