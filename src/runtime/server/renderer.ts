import { type RendererPlugin, useRuntimeConfig } from 'nuxt/server'

import { resolveOriginRewrite, rewriteHtmlToOrigin } from '../origin-fallback'
import { hasRetryMarker } from '../retry-marker'

/*
 * Плагин рендерера Nuxt (`addRendererPlugin`, Nuxt 4.7+): второй путь «через origin» (правила — `origin-fallback.ts`).
 * Запрос HTML-документа с маркером `sdg-retry` в query при заданном runtime `app.cdnURL` получает страницу, где ассеты
 * сборки указывают на собственный origin, а не на CDN: документ, уже доказавший, что путь до CDN у клиента не работает,
 * повторяет загрузку другим путём (Sentry AI-PUSHKA-BIZ-8Q). Без маркера, без `cdnURL` и при совпадении адресов
 * документ остаётся прежним — и даже не сериализуется: `document.html` собирается лениво, при первом чтении, а из
 * нетронутого документа рендерер отдаёт ответ кусками.
 *
 * Файл портативный — только `nuxt/server`, ни одного импорта `nitro` или `h3`.
 *
 * Почему хук `render:document`, а не `render:html`:
 *   - `render:document` получает ГОТОВЫЙ документ одной строкой — после всех `render:html`, в том числе тех, что
 *     повесили другие модули и сервер: ссылки в `<head>`, import map `#entry`, inline-конфиг клиента — переписывать один
 *     текст, а не куски. Адрес entry в import map рендерер кеширует на всё время своей жизни (`entryPaths`), подменить
 *     его до рендера на один запрос нельзя;
 *   - `render:html` отдаёт массивы кусков (`head`, `bodyPrepend`, `body`, `bodyAppend`), а `body` — содержимое страницы,
 *     его трогать нельзя.
 * Хук виден документу, который рендерер собирает на каждый запрос: SPA-оболочке (`ssr: false` — глобальный и через
 * `routeRules`: оболочка идёт через те же хуки, плагины приложения при этом не исполняются) и SSR-странице, как и
 * страницам ошибок.
 *
 * Ограничения. Потоковый SSR (`routeRules.streaming`) идёт хуками `render:html` (оболочка) и `render:html:chunk`, а
 * `render:document` не зовётся: такой документ не переписывается и идёт прежним путём. Предрендеренный HTML
 * (`nuxt generate`, `routeRules.prerender`) отдаёт статика, до рендерера он не доходит.
 */
export default (({ hooks }) => {
  hooks.hook('render:document', (document, { event }) => {
    if (!hasRetryMarker(event.url.search)) {
      return
    }
    const rule = resolveOriginRewrite(useRuntimeConfig().app)
    if (rule) {
      document.html = rewriteHtmlToOrigin(document.html, rule)
    }
  })
}) satisfies RendererPlugin
