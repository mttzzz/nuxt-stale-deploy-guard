/*
 * Политика Cache-Control: какой заголовок модуль ставит ответу и когда. Чистые правила без Nitro и Nuxt — их зовёт
 * серверный плагин (`server/plugin.ts`), так что проверять их можно без сервера.
 *
 * Почему не `routeRules`. Nitro v3 применяет правило `headers` ПОСЛЕ ручки, и заголовок правила перекрывает одноимённый
 * заголовок ответа: h3 v2 сливает `event.res.headers` поверх `Response` ручки. Правило модуля `/api/**` → `no-store`
 * затёрло бы `Cache-Control: private, max-age=…` у ручки, которая отдаёт файл или образец голоса. На Nitro v2 то же
 * правило ложилось ДО ручки, и ручка могла его переопределить. Поэтому политика — значение по умолчанию: заголовок
 * ставится готовому ответу, только если у него ещё нет `Cache-Control` (ручка, `routeRules` проекта или сам Nitro/Nuxt
 * свой не поставили).
 *
 * Вид пути (`createCachePolicy`) берётся из опций `htmlPaths`, `immutablePaths`, `apiPaths` и `serviceWorkerPath`.
 * Шаблоны: литеральный путь (`/service-worker.js`); `**` — любое число сегментов (`/api/**` совпадает и с `/api`, и со
 * всем, что глубже); `*` или `:name` — ровно один сегмент; `*` внутри сегмента (`/files/*.js`) — любые символы, кроме `/`.
 * Побеждает самый конкретный шаблон, как у `routeRules`: `/api/**` и `/_nuxt/**` сильнее `/**`, `/api/v2/**` сильнее
 * `/api/**`, литеральный путь сильнее любого шаблона. При равной конкретности — шаблон из опции, перечисленной позже:
 * html < immutable < api < service worker (так перекрывали друг друга ключи `routeRules` модуля до 1.0.0).
 *
 * Значение (`resolveCacheControl`) — см. функцию.
 */

export type CacheKind = 'html' | 'immutable' | 'api' | 'serviceWorker'

/** Шаблоны путей из опций модуля. */
export interface CachePaths {
  htmlPaths: readonly string[]
  immutablePaths: readonly string[]
  apiPaths: readonly string[]
  serviceWorkerPath: string
}

/** Вид пути по шаблонам опций или `undefined`, если путь не подходит ни под один. */
export type CachePolicy = (pathname: string) => CacheKind | undefined

/** HTML и service worker: ни браузер, ни прокси не должны отдавать копию, не спросив сервер. */
export const NO_STORE_HTML = 'no-cache, no-store, must-revalidate'

const CACHE_CONTROL: Record<CacheKind, string> = {
  html: 'no-cache, must-revalidate',
  immutable: 'public, max-age=31536000, immutable',
  api: 'no-store',
  serviceWorker: NO_STORE_HTML,
}

/* Конкретность сегмента шаблона: чем больше, тем он конкретнее. */
const RANK_DEEP = 1
const RANK_SINGLE = 2
const RANK_LITERAL = 3
/* Шаблон кончился раньше другого: `/a` конкретнее `/a/**`, он требует, чтобы путь на этом и закончился. */
const RANK_END = 4

const REGEXP_SPECIAL = /[.+?^${}()|[\]\\]/gu

interface Rule {
  kind: CacheKind
  test: RegExp
  /** Конкретность по сегментам шаблона: по ним правила сравниваются между собой. */
  rank: number[]
}

function compileRule(kind: CacheKind, pattern: string): Rule {
  const rank: number[] = []
  let source = ''
  for (const segment of pattern.split('/')) {
    if (segment === '') {
      continue
    }
    if (segment === '**') {
      rank.push(RANK_DEEP)
      source += '(?:/.*)?'
    } else if (segment === '*' || segment.startsWith(':')) {
      rank.push(RANK_SINGLE)
      source += '/[^/]+'
    } else if (segment.includes('*')) {
      rank.push(RANK_SINGLE)
      source += `/${segment.replaceAll(REGEXP_SPECIAL, String.raw`\$&`).replaceAll('*', '[^/]*')}`
    } else {
      rank.push(RANK_LITERAL)
      source += `/${segment.replaceAll(REGEXP_SPECIAL, String.raw`\$&`)}`
    }
  }
  return { kind, test: new RegExp(`^${source || '/'}$`, 'u'), rank }
}

/* Положительное — `left` конкретнее `right`, 0 — равны. */
function compareRank(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index++) {
    const difference = (left[index] ?? RANK_END) - (right[index] ?? RANK_END)
    if (difference !== 0) {
      return difference
    }
  }
  return 0
}

/** Правила из опций модуля. Компилируются один раз: результат зовут на каждый ответ сервера. */
export function createCachePolicy(paths: CachePaths): CachePolicy {
  /* Порядок = приоритет при равной конкретности (позже — сильнее). */
  const rules: Rule[] = [
    ...paths.htmlPaths.map((pattern) => compileRule('html', pattern)),
    ...paths.immutablePaths.map((pattern) => compileRule('immutable', pattern)),
    ...paths.apiPaths.map((pattern) => compileRule('api', pattern)),
    compileRule('serviceWorker', paths.serviceWorkerPath),
  ]
  return (pathname) => {
    let best: Rule | undefined
    for (const rule of rules) {
      if (rule.test.test(pathname) && (best === undefined || compareRank(rule.rank, best.rank) >= 0)) {
        best = rule
      }
    }
    return best?.kind
  }
}

export interface CacheDecision {
  /** Вид пути (`createCachePolicy`). */
  kind: CacheKind | undefined
  /** Статус готового ответа. */
  status: number
  /** У готового ответа уже есть `Cache-Control`: ручка, `routeRules` проекта или Nitro/Nuxt поставили свой. */
  hasCacheControl: boolean
  /** Запрос принимает `text/html`: навигация браузера. */
  acceptsHtml: boolean
}

/**
 * `Cache-Control`, который модуль ставит ответу, или `undefined` — не трогать.
 *
 *   - Запрос принимает `text/html` → `no-cache, no-store, must-revalidate` при любом статусе и поверх заголовка ручки,
 *     как и в 0.x: HTML защищён от эвристического кеша Safari, а документ второго пути (маркер `sdg-retry`) не оседает в
 *     кеше как страница без маркера.
 *   - Иначе значение по умолчанию по виду пути — api: `no-store`; immutable: `public, max-age=31536000, immutable`; html:
 *     `no-cache, must-revalidate`; service worker: `no-cache, no-store, must-revalidate` — и только если ответа с
 *     `Cache-Control` ещё нет.
 *   - Ответам с ошибкой (≥ 400) значение по умолчанию не ставится: их `Cache-Control` решают Nitro и Nuxt, а `immutable`
 *     на 404 несуществующего чанка закрепил бы отсутствие файла на год.
 */
export function resolveCacheControl({ kind, status, hasCacheControl, acceptsHtml }: CacheDecision): string | undefined {
  if (acceptsHtml) {
    return NO_STORE_HTML
  }
  if (kind === undefined || hasCacheControl || status >= 400) {
    return undefined
  }
  return CACHE_CONTROL[kind]
}
