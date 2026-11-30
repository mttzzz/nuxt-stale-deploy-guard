import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

function stub(file: string): string {
  return fileURLToPath(new URL(`test/unit/stubs/${file}`, import.meta.url))
}

export default defineConfig({
  resolve: {
    alias: {
      /* Nuxt-алиас `#app` существует только внутри сборки Nuxt; в unit-тестах плагина (plugin-client.test.ts)
         его место занимает заглушка. E2E-сборки фикстур этот алиас не затрагивает. */
      '#app': stub('nuxt-app.ts'),
      /* То же для сервера: `nitro` и два виртуальных модуля `nuxt/server` живут только внутри собранного сервера
         (server/plugin.ts, server/renderer.ts). Сам `nuxt/server` в тестах настоящий (см. `server.deps.inline`). */
      nitro: stub('nitro.ts'),
      'nuxt/internal/server-runtime-config': stub('server-runtime-config.ts'),
      'nuxt/internal/server-app-config': stub('server-app-config.ts'),
    },
  },
  test: {
    /* Алиасы действуют только на то, что Vite обрабатывает сам: пакет `nuxt` по умолчанию вынесен во внешние зависимости
       и грузится Node'ом напрямую. Портативная часть сервера (`nuxt/server`) инлайнится, чтобы её импорты виртуальных
       модулей прошли через алиасы выше. */
    server: { deps: { inline: [/[\\/]nuxt[\\/]dist[\\/]server[\\/]/u] } },
  },
})
