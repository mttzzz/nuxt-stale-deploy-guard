import { definePlugin } from 'nitro'
import { getRequestHeader, getRequestURL, useRuntimeConfig } from 'nuxt/server'

/*
 * Плагин Nitro v3 (вариант `nitro3` регистрации `addNitroPlugin`): заголовки на каждом ответе — `x-app-build-id`
 * (`app.buildId` из runtime-конфига под именем из опции `buildIdHeader`) и no-store на HTML (запрос с
 * `Accept: text/html`) и на service worker. Второй путь «через origin» живёт не здесь, а в плагине рендерера
 * (`renderer.ts`): для хуков `request` и `response` у `nuxt/server` поверхности нет, поэтому это единственный файл
 * модуля, который импортирует `nitro`.
 *
 * Почему хук `response`, а не `request`. `response` получает готовый `Response` — ответ рендерера, обработчика API,
 * статического файла и ошибки — и записанные в него заголовки уходят клиенту. Заголовки, записанные в `request`,
 * попали бы в `event.res.headers`: h3 v2 сливает их только в успешный ответ (у ошибки свои `errHeaders`), а правило
 * `routeRules.headers`, которое Nitro v3 применяет ПОСЛЕ обработчика, перекрывает их. Поэтому build-id не стоял бы на
 * ответах-ошибках, а no-store на HTML проигрывал бы правилу модуля `no-cache, must-revalidate` (`routeRules` в
 * `module.ts` остаются основным слоем защиты; хук — подстраховка, как и раньше, когда его роль играл `beforeResponse`
 * Nitro v2).
 *
 * Ограничение: у `Response`, который обработчик вернул из `fetch()` или `Response.redirect()`, заголовки неизменяемы, и
 * запись в них бросает. С правилами модуля этого не случается: правило `headers` на `/**` кладёт заголовки в
 * `event.res.headers`, и h3 пересобирает такой ответ с ними, так что хук видит изменяемый. Без этого правила
 * (`htmlPaths: []`) Nitro пишет ошибку в лог и отвечает без заголовков модуля — обработчику стоит вернуть
 * `new Response(upstream.body, upstream)`.
 */
const NO_STORE_HTML = 'no-cache, no-store, must-revalidate'

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('response', (response, event) => {
    const config = useRuntimeConfig()
    const opts = config.public.staleDeployGuard!
    const buildId = typeof config.app.buildId === 'string' ? config.app.buildId : ''
    const { headers } = response

    if (buildId) {
      headers.set(opts.buildIdHeader, buildId)
    }

    const { pathname } = getRequestURL(event)
    const accept = getRequestHeader(event, 'accept') ?? ''
    if (pathname === opts.serviceWorkerPath || accept.includes('text/html')) {
      headers.set('Cache-Control', NO_STORE_HTML)
    }
    if (pathname === opts.serviceWorkerPath) {
      headers.set('Service-Worker-Allowed', '/')
    }
  })
})
