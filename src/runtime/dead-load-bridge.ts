import type { RetryFailedKind } from './chunk-reload-guard'

/*
 * Мост клиентского плагина (`plugin.client.ts`) к inline-скрипту «мёртвая первая загрузка» (`dead-load.ts`).
 * Отдельный модуль, а не часть dead-load.ts: плагин живёт в клиентском бандле консьюмера, и импорт текста
 * скрипта (~5 КБ) утащил бы его туда же.
 *
 * Скрипт стоит в head и кладёт мост в общее состояние — `window.__sdgDeadLoad` (см. inline-screen.ts):
 *   - `fail(kind, error?, url?)` — pre-mount сбой чанка: скрипт сам решает — повтор с маркером `sdg-retry` (повтор
 *     идёт вторым путём: сервер отдаёт страницу с ассетами с собственного origin, если задан `app.cdnURL`; см.
 *     `retry-marker.ts`) или экран «Страница не загрузилась» + событие `retry-failed` (экран — когда маркер в URL уже
 *     есть либо страницу меньше cooldown'а назад открыл reload guard'а: автоповтор потрачен). Идемпотентно (реагирует
 *     на первый сбой);
 *   - `mounted()` — `app:mounted` случился: скрипт больше ни на что не реагирует;
 *   - `handled()` — «документ уже пережил сбой» (автоповтор сделан, показан экран «не загрузилась» или — на
 *     документе, отрендеренном на сервере, — сбой молча поглощён: см. `SSR_MARKER_ATTR`). Есть только в
 *     inline-скрипте ≥ 0.6.1: у старого моста (0.6.0) такого метода нет, и такой документ считается НЕ
 *     обработанным — поведение прежнее.
 * Моста нет (dev, где inline-скрипты не добавляются, или старый кешированный HTML без него) — плагин ведёт
 * себя как раньше: HEAD-пробы, verify-before-reload и события not-stale/circuit-breaker/cooldown.
 *
 * Маркер повтора `sdg-retry` (ключ, `hasRetryMarker`, `withRetryMarker`) — отдельный листовой модуль
 * `retry-marker.ts`: его берут ещё и guard, и серверный плагин. Литерал `sdg-retry` есть и в тексте скрипта (там
 * строка, а не импорт); их равенство держит тест, который гоняет и скрипт, и плагин.
 *
 * `SSR_MARKER_ATTR` — атрибут `<html data-sdg-ssr="">`, метка «документ отрендерен на сервере». Её ставит
 * серверный плагин модуля (`plugin.server.ts`), а inline-скрипт читает ОДИН раз при старте: на помеченном
 * документе он не прячет содержимое (ни оверлея, ни перезагрузки, ни события — см. `dead-load.ts`). Литерал
 * `data-sdg-ssr` есть и в тексте скрипта (там строка, а не импорт); их равенство держит тест, который
 * гоняет и скрипт, и плагин.
 */

export const DEAD_LOAD_GLOBAL = '__sdgDeadLoad'
export const SSR_MARKER_ATTR = 'data-sdg-ssr'

export interface DeadLoadBridge {
  fail: (kind: RetryFailedKind, error?: unknown, url?: string) => void
  mounted: () => void
  /* «Документ уже пережил сбой» (автоповтор, экран «Страница не загрузилась» или молчаливое поглощение сбоя на
     SSR-документе). Необязателен: мост inline-скрипта 0.6.0 такого метода не знает — такой документ считается
     НЕ обработанным. */
  handled?: () => boolean
}

function isDeadLoadBridge(value: unknown): value is DeadLoadBridge {
  return (
    typeof value === 'object' &&
    value !== null &&
    'fail' in value &&
    typeof value.fail === 'function' &&
    'mounted' in value &&
    typeof value.mounted === 'function'
  )
}

/* Мост inline-скрипта, если он есть на странице. Читается один раз при старте плагина. */
export function readDeadLoadBridge(): DeadLoadBridge | undefined {
  const candidate: unknown = Reflect.get(globalThis, DEAD_LOAD_GLOBAL)
  return isDeadLoadBridge(candidate) ? candidate : undefined
}

/* «Документ уже пережил сбой?» — контракт владельца: после автоповтора или экрана «Страница не загрузилась»
   клиентский плагин молчит до конца жизни документа (иначе уходящая страница шлёт ложный «билд актуален»:
   Sentry KP-MODMB-COM-1H, 21.10.2026). Мост без `handled` (inline-скрипт 0.6.0) → false: поведение прежнее. */
export function isDeadLoadHandled(bridge: DeadLoadBridge | undefined): boolean {
  const handled = bridge?.handled
  if (typeof handled !== 'function') {
    return false
  }
  try {
    return handled()
  } catch {
    return false
  }
}
