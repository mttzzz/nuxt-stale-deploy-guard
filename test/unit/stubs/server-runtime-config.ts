/*
 * Заглушка `nuxt/internal/server-runtime-config` для unit-тестов серверных плагинов (подключена через vitest.config.ts):
 * настоящий `nuxt/server` берёт runtime-конфиг у виртуального модуля сборки сервера, которого вне сборки нет. Хелперы
 * `nuxt/server` (`useRuntimeConfig`, `getRequestURL`, `getRequestHeader`) в тестах настоящие — подменён только источник
 * конфига. Тест управляет им через `runtimeConfigStub.config` (поля `app` и `public.staleDeployGuard`).
 */

export const runtimeConfigStub = {
  config: {
    app: { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', buildId: 'build-a' } as Record<string, unknown>,
    public: {
      staleDeployGuard: {
        buildIdHeader: 'x-app-build-id',
        htmlPaths: ['/**'],
        immutablePaths: ['/_nuxt/**'],
        apiPaths: ['/api/**'],
        serviceWorkerPath: '/service-worker.js',
      } as Record<string, unknown>,
    },
  },
}

export function useRuntimeConfig() {
  return runtimeConfigStub.config
}
