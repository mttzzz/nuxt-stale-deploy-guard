import MyModule from '../../../src/module'

export default defineNuxtConfig({
  modules: [MyModule],
  /* Нативный Nitro v3: слой совместимости с Nitro v2 выключен — модуль на нём не держится. */
  nitroLegacy: false,
  ssr: false,
  routeRules: {
    /* user routeRule на конкретный путь — должен победить дефолтный no-store от модуля */
    '/api/sensitive': { headers: { 'cache-control': 'private, max-age=60' } },
  },
  compatibilityDate: '2025-10-25',
})
