import MyModule from '../../../src/module'

export default defineNuxtConfig({
  modules: [MyModule],
  /* Нативный Nitro v3: слой совместимости с Nitro v2 выключен — модуль на нём не держится. */
  nitroLegacy: false,
  ssr: false,
  compatibilityDate: '2025-10-25',
  staleDeployGuard: {
    buildIdHeader: 'x-foo-build',
    apiPaths: ['/api/v2/**'],
  },
})
