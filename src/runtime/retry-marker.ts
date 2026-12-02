/*
 * Маркер повтора страницы — ключ `sdg-retry` в query URL. Один контракт на три стороны (отдельный листовой модуль без
 * импортов: его берут и клиентский плагин, и guard, и серверный плагин Nitro):
 *   - inline-скрипт `dead-load.ts` ставит маркер на автоповторе страницы (`location.replace`, значение — kind сбоя
 *     `chunk` | `entry` или `stopped` у повтора остановленной загрузки; в тексте скрипта литерал, а не импорт — их
 *     равенство держит тест);
 *   - guard ставит его на цель reload'а упавшего перехода (`withRetryMarker`, значение `chunk`);
 *   - сервер (`server/plugin.ts`) видит маркер в URL запроса документа (`hasRetryMarker`) и отдаёт страницу ВТОРЫМ
 *     путём: ассеты сборки — с собственного origin, а не с CDN (`origin-fallback.ts`). Это и есть смысл маркера:
 *     документ, который уже доказал, что путь до CDN у этого клиента не работает, второй раз туда не ходит;
 *   - клиентский плагин после `app:mounted` убирает маркер из адреса (`router.replace`).
 * Маркер в URL значит и «автоповтор потрачен»: сбой до монтирования на такой странице ведёт сразу на экран «Страница
 * не загрузилась» (`dead-load.ts`).
 */

export const RETRY_MARKER_KEY = 'sdg-retry'

const MARKER_PATTERN = new RegExp(`(?:^|[?&])${RETRY_MARKER_KEY}(?:=|&|$)`, 'u')

/** Есть ли в query ключ маркера (значение любое, в том числе пустое). `search` — с ведущим `?` или без. */
export function hasRetryMarker(search: string): boolean {
  return MARKER_PATTERN.test(search)
}

/**
 * Цель с маркером: путь, прочие query и hash сохраняются, маркер встаёт в конец query (до hash), уже имеющийся
 * маркер не дублируется и не меняется. Та же сборка адреса, что и у `retryUrl` в inline-скрипте.
 */
export function withRetryMarker(target: string, kind: string): string {
  const hashAt = target.indexOf('#')
  const base = hashAt === -1 ? target : target.slice(0, hashAt)
  const hash = hashAt === -1 ? '' : target.slice(hashAt)
  const queryAt = base.indexOf('?')
  if (queryAt !== -1 && hasRetryMarker(base.slice(queryAt))) {
    return target
  }
  let glue = '?'
  if (queryAt !== -1) {
    glue = /[?&]$/u.test(base) ? '' : '&'
  }
  return `${base}${glue}${RETRY_MARKER_KEY}=${kind}${hash}`
}
