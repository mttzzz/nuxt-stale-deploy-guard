import { defineNuxtModule, createResolver, addNitroPlugin, addRendererPlugin, addPlugin, getNitroVersion } from '@nuxt/kit';
import { defu } from 'defu';
import { DEFAULT_LOAD_TIMEOUT_MS, DEAD_LOAD_SCRIPT_PRIORITY, DEAD_LOAD_SCRIPT_KEY, buildDeadLoadScript } from '../dist/runtime/dead-load.js';
import { IMPORTMAP_CHECK_SCRIPT_KEY, buildImportmapCheckScript } from '../dist/runtime/importmap-check.js';
import { resolveScreenTexts, resolveScreenTheme } from '../dist/runtime/screen-config.js';

const DEFAULTS = {
  buildIdHeader: "x-app-build-id",
  htmlPaths: ["/**"],
  immutablePaths: ["/_nuxt/**"],
  apiPaths: ["/api/**"],
  serviceWorkerPath: "/service-worker.js",
  pollIntervalMs: 0,
  cooldownMs: 1e4,
  circuitBreaker: { maxAttempts: 3, windowMs: 5 * 6e4 },
  skipInDev: true,
  theme: resolveScreenTheme(),
  texts: resolveScreenTexts(),
  loadTimeoutMs: DEFAULT_LOAD_TIMEOUT_MS
};
function shouldEnableClientGuard(opts, isDev) {
  if (opts.skipInDev && isDev) {
    return false;
  }
  return true;
}
function assertNitroV3(nuxt) {
  if (getNitroVersion(nuxt) === 3) {
    return;
  }
  throw new Error(
    "[@mttzzz/nuxt-stale-deploy-guard] \u0432\u0435\u0440\u0441\u0438\u044F 1.x \u0440\u0430\u0431\u043E\u0442\u0430\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E \u043D\u0430 Nitro v3: \u0434\u043E\u0431\u0430\u0432\u044C\u0442\u0435 `nitro` \u0432 dependencies \u043F\u0440\u043E\u0435\u043A\u0442\u0430 (Nuxt \u0432\u044B\u0431\u0438\u0440\u0430\u0435\u0442 \u0441\u0435\u0440\u0432\u0435\u0440 \u043F\u043E package.json: `nitro` \u2014 Nitro v3, `nitropack` \u2014 Nitro v2). \u041D\u0430 Nitro v2 \u043E\u0441\u0442\u0430\u0432\u0430\u0439\u0442\u0435\u0441\u044C \u043D\u0430 0.10.x."
  );
}
const module$1 = defineNuxtModule({
  meta: {
    name: "@mttzzz/nuxt-stale-deploy-guard",
    configKey: "staleDeployGuard",
    compatibility: { nuxt: ">=4.7.0", server: "nitro3" }
  },
  /*
   * Defaults пустой намеренно: defineNuxtModule(...defaults) применяет defu(user, defaults),
   * а defu конкатенирует массивы (['/api/v2/**'] + ['/api/**']). Нам нужен replace на массивах,
   * поэтому раскрываем дефолты вручную ниже через `??`.
   */
  defaults: {},
  setup(opts, nuxt) {
    assertNitroV3(nuxt);
    const resolver = createResolver(import.meta.url);
    const resolved = {
      buildIdHeader: opts.buildIdHeader ?? DEFAULTS.buildIdHeader,
      htmlPaths: opts.htmlPaths ?? DEFAULTS.htmlPaths,
      immutablePaths: opts.immutablePaths ?? DEFAULTS.immutablePaths,
      apiPaths: opts.apiPaths ?? DEFAULTS.apiPaths,
      serviceWorkerPath: opts.serviceWorkerPath ?? DEFAULTS.serviceWorkerPath,
      pollIntervalMs: opts.pollIntervalMs ?? DEFAULTS.pollIntervalMs,
      cooldownMs: opts.cooldownMs ?? DEFAULTS.cooldownMs,
      circuitBreaker: defu(opts.circuitBreaker, DEFAULTS.circuitBreaker),
      skipInDev: opts.skipInDev ?? DEFAULTS.skipInDev,
      theme: resolveScreenTheme(opts.theme),
      texts: resolveScreenTexts(opts.texts),
      loadTimeoutMs: opts.loadTimeoutMs ?? DEFAULTS.loadTimeoutMs
    };
    const ourRules = {};
    for (const p of resolved.htmlPaths) {
      ourRules[p] = { headers: { "cache-control": "no-cache, must-revalidate" } };
    }
    for (const p of resolved.immutablePaths) {
      ourRules[p] = { headers: { "cache-control": "public, max-age=31536000, immutable" } };
    }
    for (const p of resolved.apiPaths) {
      ourRules[p] = { headers: { "cache-control": "no-store" } };
    }
    ourRules[resolved.serviceWorkerPath] = {
      headers: {
        "cache-control": "no-cache, no-store, must-revalidate",
        "service-worker-allowed": "/"
      }
    };
    nuxt.options.routeRules = defu(nuxt.options.routeRules, ourRules);
    nuxt.options.runtimeConfig.public.staleDeployGuard = defu(
      nuxt.options.runtimeConfig.public.staleDeployGuard,
      resolved
    );
    addNitroPlugin({ nitro3: resolver.resolve("./runtime/server/plugin") });
    addRendererPlugin(resolver.resolve("./runtime/server/renderer"));
    if (shouldEnableClientGuard(resolved, nuxt.options.dev)) {
      addPlugin({ src: resolver.resolve("./runtime/plugin.client"), mode: "client" });
    }
    if (!nuxt.options.dev) {
      const screenConfig = { theme: resolved.theme, texts: resolved.texts };
      nuxt.options.app.head.script ??= [];
      nuxt.options.app.head.script.push(
        {
          key: DEAD_LOAD_SCRIPT_KEY,
          innerHTML: buildDeadLoadScript({ ...screenConfig, loadTimeoutMs: resolved.loadTimeoutMs }),
          tagPosition: "head",
          tagPriority: DEAD_LOAD_SCRIPT_PRIORITY
        },
        {
          key: IMPORTMAP_CHECK_SCRIPT_KEY,
          innerHTML: buildImportmapCheckScript(screenConfig),
          tagPosition: "bodyClose"
        }
      );
      addPlugin({ src: resolver.resolve("./runtime/plugin.server"), mode: "server" });
    }
  }
});

export { module$1 as default, shouldEnableClientGuard };
