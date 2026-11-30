import { withRetryMarker } from "./retry-marker.js";
import { isStaleChunkError } from "./stale-chunk.js";
export const CHUNK_RELOAD_COOLDOWN_KEY = "chunk-reload:last-reload-at";
export const CHUNK_RELOAD_ATTEMPTS_KEY = "chunk-reload:attempts";
export const CHUNK_RELOAD_COOLDOWN_MS = 1e4;
export const CHUNK_RELOAD_CIRCUIT_WINDOW_MS = 5 * 60 * 1e3;
export const CHUNK_RELOAD_CIRCUIT_MAX_ATTEMPTS = 3;
export const CHUNK_RELOAD_PROBES = 4;
export const CHUNK_RELOAD_PROBE_DELAY_MS = 400;
export const LOAD_TIMEOUT_EVENT = "app:load-timeout";
function defaultSleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
export function createChunkReloadGuard(deps) {
  let verifyInFlight = false;
  let reloadRequestedAt = null;
  function requestReload(target) {
    markReloadNow();
    reloadRequestedAt = deps.now();
    if (target === void 0) {
      deps.reload();
    } else {
      deps.reload(target);
    }
  }
  function inCooldown() {
    const raw = deps.storage.getItem(CHUNK_RELOAD_COOLDOWN_KEY);
    const last = raw ? Number(raw) : 0;
    return Number.isFinite(last) && deps.now() - last < CHUNK_RELOAD_COOLDOWN_MS;
  }
  function markReloadNow() {
    deps.storage.setItem(CHUNK_RELOAD_COOLDOWN_KEY, String(deps.now()));
  }
  function recordAttemptAndCount() {
    const now = deps.now();
    const raw = deps.storage.getItem(CHUNK_RELOAD_ATTEMPTS_KEY);
    let existing = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          existing = parsed.filter((t) => typeof t === "number" && Number.isFinite(t));
        }
      } catch {
        existing = [];
      }
    }
    const fresh = existing.filter((t) => now - t < CHUNK_RELOAD_CIRCUIT_WINDOW_MS);
    fresh.push(now);
    deps.storage.setItem(CHUNK_RELOAD_ATTEMPTS_KEY, JSON.stringify(fresh));
    return fresh.length;
  }
  async function collectProbes(path, stopOnMismatch, currentBuildId) {
    const sleep = deps.sleep ?? defaultSleep;
    async function probe(attempt, seen) {
      let serverBuildId = "";
      try {
        serverBuildId = await deps.fetchServerBuildId(path, attempt);
      } catch {
        serverBuildId = "";
      }
      const collected = [...seen, serverBuildId];
      if (stopOnMismatch && serverBuildId && serverBuildId !== currentBuildId) {
        return collected;
      }
      if (attempt + 1 >= CHUNK_RELOAD_PROBES) {
        return collected;
      }
      await sleep(CHUNK_RELOAD_PROBE_DELAY_MS);
      return probe(attempt + 1, collected);
    }
    return probe(0, []);
  }
  async function verify(path, decide, stopOnMismatch, reportBlocked) {
    const currentBuildId = deps.getBuildId();
    if (!currentBuildId) {
      reportBlocked?.({ reason: "no-build-id" });
      return;
    }
    if (inCooldown()) {
      if (reloadRequestedAt === null) {
        reportBlocked?.({ reason: "cooldown", buildId: currentBuildId });
      }
      return;
    }
    if (verifyInFlight) {
      return;
    }
    const startedAt = deps.now();
    verifyInFlight = true;
    try {
      const probes = await collectProbes(path, stopOnMismatch, currentBuildId);
      if (reloadRequestedAt !== null && reloadRequestedAt >= startedAt) {
        return;
      }
      if (!decide(probes, currentBuildId)) {
        reportBlocked?.({ reason: "not-stale", probes, buildId: currentBuildId });
        return;
      }
      const attempts = recordAttemptAndCount();
      if (attempts > CHUNK_RELOAD_CIRCUIT_MAX_ATTEMPTS) {
        reportBlocked?.({
          reason: "circuit-breaker",
          probes,
          buildId: currentBuildId,
          attempts,
          windowMs: CHUNK_RELOAD_CIRCUIT_WINDOW_MS
        });
        return;
      }
      requestReload();
    } finally {
      verifyInFlight = false;
    }
  }
  function verifyAndReload(path, error) {
    return verify(
      path,
      (probes, currentBuildId) => probes.some((id) => id !== "" && id !== currentBuildId),
      true,
      (fields) => {
        deps.dispatchBlocked({ ...fields, error });
      }
    );
  }
  function verifyConvergedAndReload(path = "") {
    return verify(
      path,
      (probes, currentBuildId) => {
        const [first] = probes;
        return Boolean(first) && first !== currentBuildId && probes.every((id) => id === first);
      },
      false
    );
  }
  function handleStaleChunkError(err, path = "") {
    if (isStaleChunkError(err)) {
      void verifyAndReload(path, err);
    }
  }
  function handleFailedNavigation(err, target) {
    if (!isStaleChunkError(err)) {
      return;
    }
    const buildId = deps.getBuildId();
    if (inCooldown()) {
      if (reloadRequestedAt === null) {
        deps.dispatchBlocked({ reason: "cooldown", error: err, buildId });
      }
      return;
    }
    const attempts = recordAttemptAndCount();
    if (attempts > CHUNK_RELOAD_CIRCUIT_MAX_ATTEMPTS) {
      deps.dispatchBlocked({
        reason: "circuit-breaker",
        error: err,
        probes: [],
        buildId,
        attempts,
        windowMs: CHUNK_RELOAD_CIRCUIT_WINDOW_MS
      });
      return;
    }
    requestReload(withRetryMarker(target, "chunk"));
  }
  return {
    verifyAndReload: (path, error) => verifyAndReload(path ?? "", error),
    verifyConvergedAndReload: (path) => verifyConvergedAndReload(path ?? ""),
    handleStaleChunkError: (err, path) => {
      handleStaleChunkError(err, path ?? "");
    },
    handleFailedNavigation: (err, target) => {
      handleFailedNavigation(err, target);
    }
  };
}
