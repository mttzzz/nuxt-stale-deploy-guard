/*
 * Заглушка `nitropack/runtime` для unit-теста серверного плагина Nitro (`src/runtime/server/plugin.ts`, подключена через
 * vitest.config.ts): настоящий рантайм Nitro существует только внутри собранного сервера. Тест управляет runtime-конфигом
 * через `nitroStub.config` (поля `app` и `public.staleDeployGuard`); плагин отдаётся как сам setup-колбэк.
 */

export const nitroStub = {
  config: {
    app: { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', buildId: 'build-a' } as Record<string, unknown>,
    public: { staleDeployGuard: { buildIdHeader: 'x-app-build-id', serviceWorkerPath: '/service-worker.js' } },
  },
}

/* Заглушка defineNitroPlugin отдаёт сам setup-колбэк — плагин вызывается как обычная функция. */
export function defineNitroPlugin(setup: unknown): unknown {
  return setup
}

export function useRuntimeConfig() {
  return nitroStub.config
}
