import { getHeader, getRequestURL, setHeader } from 'h3'
import { defineNitroPlugin, useRuntimeConfig } from 'nitropack/runtime'

import { isHtmlResponse, resolveOriginRewrite, rewriteHtmlToOrigin } from '../origin-fallback'
import { hasRetryMarker } from '../retry-marker'

/*
 * Серверный плагин Nitro: заголовки (build-id, no-store на HTML и service worker) и второй путь «через origin».
 *
 * Второй путь (правила — `origin-fallback.ts`). Запрос HTML-документа с маркером `sdg-retry` в query при заданном
 * runtime `app.cdnURL` получает страницу, где ассеты сборки указывают на собственный origin, а не на CDN: документ,
 * уже доказавший, что путь до CDN у клиента не работает, повторяет загрузку другим путём (Sentry AI-PUSHKA-BIZ-8Q).
 * Без маркера, без `cdnURL` и для не-HTML ответа плагин ничего не меняет — ответ остаётся прежним байт в байт.
 * HTML отдаётся no-cache/no-store (`applyHeaders`), поэтому вариант ответа по query не может осесть в кеше как
 * страница без маркера.
 *
 * Почему хук `render:response`, а не `render:html` или `beforeResponse`:
 *   - `render:response` зовёт nitropack-обёртка `defineRenderHandler`, через которую идёт рендерер Nuxt (проверено по
 *     исходникам: `nuxt` 4.6.4, `@nuxt/nitro-server` 4.2.2, 4.4.2, 4.5.2 — `handlers/renderer`; он рендерит и SPA-оболочку
 *     `ssr: false`, и SSR-документ). Тело обычного документа там — ГОТОВАЯ строка: ссылки в `<head>`, import map `#entry`,
 *     inline-конфиг клиента и всё, что положили в него другие модули через `render:html`, — переписывать один текст,
 *     а не куски. Адрес entry в import map рендерер кеширует на процесс (`entryImportMapPath`), подменить его до
 *     рендера на один запрос нельзя;
 *   - `render:html` отдаёт массивы кусков (`head`, `bodyPrepend`, `body`, `bodyAppend`), состав и порядок которых
 *     зависят от версии рендерера (с 4.5 есть и потоковый вариант с отдельным `render:html:chunk`), а `body` — это
 *     содержимое страницы, его трогать нельзя;
 *   - `beforeResponse` срабатывает на любой ответ (API, статика, ошибки), и тело там уже может быть потоком.
 * Ограничения: потоковый SSR (`routeRules.streaming`, Nuxt 4.5+) отдаёт тело потоком, а не строкой, — такой документ
 * не переписывается и идёт прежним путём; предрендеренный HTML отдаёт статика, до рендерера он не доходит.
 */

const NO_STORE_HTML = 'no-cache, no-store, must-revalidate'

function applyHeaders(event: Parameters<typeof getRequestURL>[0]) {
  const config = useRuntimeConfig(event)
  const opts = config.public.staleDeployGuard!
  const buildId = typeof config.app.buildId === 'string' ? config.app.buildId : ''

  if (buildId) {
    setHeader(event, opts.buildIdHeader, buildId)
  }

  /*
   * Подстраховка к routeRules: если консьюмер где-то перетёр headers (handler пишет
   * setHeader позже), мы выставим no-store на HTML по Accept: text/html и на
   * serviceWorkerPath. Основной слой защиты всё ещё routeRules в module.ts.
   */
  const { pathname } = getRequestURL(event)
  const accept = getHeader(event, 'accept') ?? ''
  if (pathname === opts.serviceWorkerPath || accept.includes('text/html')) {
    setHeader(event, 'Cache-Control', NO_STORE_HTML)
  }
  if (pathname === opts.serviceWorkerPath) {
    setHeader(event, 'Service-Worker-Allowed', '/')
  }
}

/* Ответ рендерера: `body` — строка у обычного документа и поток у потокового SSR, `headers` — запись заголовков. */
interface RenderedResponse {
  body?: unknown
  headers?: Readonly<Record<string, unknown>>
}

function rewriteRetryDocument(response: RenderedResponse, event: Parameters<typeof getRequestURL>[0]) {
  if (!hasRetryMarker(getRequestURL(event).search)) {
    return
  }
  if (typeof response.body !== 'string' || !isHtmlResponse(response.headers)) {
    return
  }
  const rule = resolveOriginRewrite(useRuntimeConfig(event).app)
  if (rule) {
    response.body = rewriteHtmlToOrigin(response.body, rule)
  }
}

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => {
    applyHeaders(event)
  })
  nitroApp.hooks.hook('beforeResponse', (event) => {
    applyHeaders(event)
  })
  nitroApp.hooks.hook('render:response', (response, { event }) => {
    rewriteRetryDocument(response, event)
  })
})
