import MyModule from '../../../src/module'

/*
 * Фикстура второго пути «через origin» (README, «Второй путь: документ, переживший сбой CDN»): SPA, как ai.pushka.biz.
 * Сборка обычная (`/_nuxt/`), а адрес CDN задаёт РАНТАЙМ — `NUXT_APP_CDN_URL`, его выставляет e2e-тест. Страницы:
 * `about` — чанк без стилей, `styled` — чанк со своим CSS (сбой `<link rel="stylesheet">` у Vite — «Unable to preload
 * CSS»), `boom` — модуль, который бросает ошибку при ИСПОЛНЕНИИ (так падал shiki в Safari 17.5, Sentry
 * AI-PUSHKA-BIZ-8Q). Глобальный CSS нужен, чтобы в документе был стиль entry (адрес ассета сборки в `<link>`).
 */
export default defineNuxtConfig({
  modules: [MyModule],
  /* Нативный Nitro v3: слой совместимости с Nitro v2 выключен — модуль на нём не держится. */
  nitroLegacy: false,
  ssr: false,
  compatibilityDate: '2025-10-25',
  css: ['~/assets/css/main.css'],
})
