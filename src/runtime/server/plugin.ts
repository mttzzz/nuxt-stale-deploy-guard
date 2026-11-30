import { definePlugin } from 'nitro'
import { getRequestHeader, getRequestURL, useRuntimeConfig } from 'nuxt/server'

import { type CachePolicy, createCachePolicy, resolveCacheControl } from '../cache-policy'
import type { ResolvedModuleOptions } from '../types'

/*
 * Плагин Nitro v3 (вариант `nitro3` регистрации `addNitroPlugin`): заголовки модуля на каждом ответе — `x-app-build-id`,
 * `Cache-Control` по умолчанию (политика и её причины — `cache-policy.ts`) и `Service-Worker-Allowed` на service worker.
 * Второй путь «через origin» живёт не здесь, а в плагине рендерера (`renderer.ts`): для хуков `request` и `response` у
 * `nuxt/server` поверхности нет, поэтому это единственный файл модуля, который импортирует `nitro`.
 *
 * Два хука.
 *   - `request` кладёт `x-app-build-id` в `event.res.headers` и `event.res.errHeaders`. h3 v2 сливает их в ответ любой
 *     ручки, статики и рендерера (успешный — из `headers`, ошибочный — из `errHeaders`) и при этом ПЕРЕСОБИРАЕТ `Response`
 *     ручки в изменяемый. Пересборка нужна хуку `response`: у `Response` из `fetch()` и `Response.redirect()` заголовки
 *     неизменяемы, и запись в них бросала бы (Nitro отправил бы ошибку в хук `error`, а ответ ушёл бы без заголовков
 *     модуля). До 1.0.0 пересборку обеспечивали правила `headers` в `routeRules` модуля; они ушли (причина —
 *     `cache-policy.ts`), и её дело перешло к этому хуку.
 *   - `response` видит готовый `Response` со всеми заголовками ручки и `routeRules`. Здесь `Cache-Control` ставится по
 *     умолчанию — только если ручка или `routeRules` проекта своего не поставили (правила — `resolveCacheControl`).
 *     Правило проекта с `headers: { 'cache-control': … }` по-прежнему главнее модуля: к хуку заголовок уже стоит.
 *
 * Запись в заголовки не бросает: если ответ всё же пришёл неизменяемым (минуя пересборку h3), он уходит без заголовков
 * модуля, а не с ошибкой на каждый такой запрос.
 */

/* Событие хука `request` — H3Event Nitro v3; тип хука знает только `req`. */
interface SeedableEvent {
  res: { headers: Headers; errHeaders?: Headers }
}

let compiled: { options: ResolvedModuleOptions; policy: CachePolicy } | undefined

/* Правила компилируются один раз на объект опций: runtime-конфиг Nitro v3 — один объект на процесс. */
function policyOf(options: ResolvedModuleOptions): CachePolicy {
  if (compiled?.options !== options) {
    compiled = { options, policy: createCachePolicy(options) }
  }
  return compiled.policy
}

function setHeader(headers: Headers, name: string, value: string): void {
  try {
    headers.set(name, value)
  } catch {
    // Неизменяемые заголовки (`Response.redirect()`, `fetch()`): ответ уходит без заголовка модуля.
  }
}

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => {
    const config = useRuntimeConfig()
    const buildId = typeof config.app.buildId === 'string' ? config.app.buildId : ''
    if (!buildId) {
      return
    }
    const { buildIdHeader } = config.public.staleDeployGuard!
    const { res } = event as unknown as SeedableEvent
    res.headers.set(buildIdHeader, buildId)
    res.errHeaders?.set(buildIdHeader, buildId)
  })

  nitroApp.hooks.hook('response', (response, event) => {
    const options = useRuntimeConfig().public.staleDeployGuard!
    const { pathname } = getRequestURL(event)
    const { headers } = response

    if (pathname === options.serviceWorkerPath) {
      setHeader(headers, 'Service-Worker-Allowed', '/')
    }

    const cacheControl = resolveCacheControl({
      kind: policyOf(options)(pathname),
      status: response.status,
      hasCacheControl: headers.has('cache-control'),
      acceptsHtml: (getRequestHeader(event, 'accept') ?? '').includes('text/html'),
    })
    if (cacheControl !== undefined) {
      setHeader(headers, 'Cache-Control', cacheControl)
    }
  })
})
