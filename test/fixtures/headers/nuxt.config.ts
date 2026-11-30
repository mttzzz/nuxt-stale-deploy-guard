import MyModule from '../../../src/module'

/*
 * Фикстура заголовков ответа (handler-headers.test.ts): ручки под /api со своим Cache-Control и без него, ответы с
 * неизменяемыми заголовками (`fetch()`, `Response.redirect()`) и ошибка. SPA, как ai.pushka.biz; опции модуля по умолчанию.
 */
export default defineNuxtConfig({
  modules: [MyModule],
  /* Нативный Nitro v3: слой совместимости с Nitro v2 выключен — модуль на нём не держится. */
  nitroLegacy: false,
  ssr: false,
  compatibilityDate: '2025-10-25',
})
