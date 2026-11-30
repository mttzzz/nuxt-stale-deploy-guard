export default defineNuxtConfig({
  modules: ['@mttzzz/nuxt-stale-deploy-guard'],
  /* Нативный Nitro v3: слой совместимости с Nitro v2 выключен — модуль на нём не держится. */
  nitroLegacy: false,
  ssr: false,
  devtools: { enabled: true },
  compatibilityDate: 'latest',
})
