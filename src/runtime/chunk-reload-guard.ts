import { withRetryMarker } from './retry-marker'
import { isStaleChunkError } from './stale-chunk'

/*
 * Чистая логика «verify-before-reload» для защиты от infinite reload'ов при
 * chunk-ошибках после деплоя. Используется в `runtime/plugin.client.ts`. Вынесена
 * в отдельный модуль, чтобы тестировать без Nuxt runtime.
 *
 * Semantics:
 *   - `verifyAndReload(path, error)` — реактивный вердикт для СЛОМАННОЙ вкладки (stale-chunk ошибка):
 *     фетчит server buildId пробами и релоадит, если ХОТЬ ОДНА проба увидела чужой id. Защищает
 *     от бесконечного reload'а при НЕ-deploy поломках чанка (build-bug, CDN-промах, сетевой хиккап).
 *     Ошибку вкладки guard ПРОГЛАТЫВАЕТ (preventDefault в плагине), поэтому каждый исход
 *     «перезагрузки не будет» обязан дойти до слушателя события `app:chunk-reload-blocked` через
 *     `deps.dispatchBlocked` (причины и поля — `ChunkReloadBlockedDetail`). Иначе вкладка остаётся
 *     мёртвой, а в Sentry тишина: ignoreErrors режет сами stale-chunk ошибки (прод-инцидент
 *     ai.pushka.biz 15.10.2026: iOS 16.0.2 без import maps → 4 пробы, build-id совпал → ничего).
 *     Молча пропускается только вызов, упёршийся в `verifyInFlight`: свой исход отправит идущая
 *     верификация.
 *   - `verifyConvergedAndReload(path)` — проактивный вердикт для РАБОТАЮЩЕЙ вкладки (опциональный
 *     poll): релоадит только когда ВСЕ пробы единогласно увидели один и тот же чужой id — флот
 *     сошёлся на новом билде. Вердикт «хоть одна проба» здесь ложный: в окне rolling-деплоя вкладка
 *     на НОВОМ билде видит старый под, перезагружается и приезжает на старый билд — цикл до
 *     circuit breaker'а (ai.pushka.biz 09.09.2026, replicas=2, maxSurge=1). Ошибку он не глотает
 *     (вкладка работает), поэтому событий НЕ шлёт ни при каком исходе, включая circuit breaker.
 *   - `handleStaleChunkError(err, path)` — фильтрует известные stale-chunk паттерны
 *     и триггерит verifyAndReload, передавая исходную ошибку.
 *   - `handleFailedNavigation(err, target)` — переход на маршрут упал на чанке (`router.onError`): reload СРАЗУ на
 *     целевой маршрут, без проб и при любом build-id. Вкладка уже доказанно сломана, и вердикт её не лечит: Chromium
 *     запоминает упавший `import()` в module map документа до конца его жизни и повторно чанк не запрашивает, а
 *     плагин глотает `vite:preloadError` (`preventDefault`) — Vite-хелпер отдаёт `undefined`, vue-router падает
 *     `Couldn't resolve component`, и штатный reload Nuxt (`emitRouteChunkError: 'automatic'`) не срабатывает: его
 *     `chunkErrors` этой ошибки не знают. Без reload ссылка мертва до F5 (Sentry AI-PUSHKA-BIZ-8Q, 05.11.2026: VPN
 *     оборвал prefetch чанка, `not-stale`, и переход по этой ссылке в той же вкладке уже не открылся бы). Cooldown и
 *     circuit breaker — общие с верификацией; идущая верификация того же сбоя после этого reload вердикт не выносит.
 *     К цели добавляется маркер `sdg-retry=chunk` (`withRetryMarker`, прочие query и hash на месте): страница идёт
 *     ВТОРЫМ путём — сервер отдаёт её с ассетами с собственного origin, если задан `app.cdnURL` (`origin-fallback.ts`).
 *     Маркер — и признак «автоповтор потрачен»: повторный сбой до монтирования покажет экран «не загрузилась».
 *   - Cooldown (10s) + verifyInFlight защищают от параллельных вызовов/race'ов. Cooldown, начатый ЭТОЙ
 *     страницей, событий не шлёт: reload уже вызван, вкладка доживает до выгрузки (навигация не мгновенна),
 *     и хвостовые ошибки чанков в этом окне — ещё старая страница. Иначе каждая устаревшая вкладка на
 *     каждом деплое слала бы «чанк упал сразу после перезагрузки». Cooldown в sessionStorage переживает
 *     reload, флаг в памяти — нет: на новой странице повторный сбой после монтирования сообщается как `cooldown`.
 *     Штамп cooldown'а (`CHUNK_RELOAD_COOLDOWN_KEY`) читает и inline-скрипт `dead-load.ts` (ниже): reload guard'а
 *     — уже потраченный автоповтор страницы, поэтому сбой ДО монтирования на новой странице второго reload не даёт.
 *   - Circuit breaker (3 reload'а в окне 5 мин) предотвращает бесконечный flash;
 *     на 4-й попытке реактивный вердикт дёргает `dispatchBlocked`, чтобы слушатель
 *     (error-boundary, Sentry) узнал, что вкладка осталась без reload'а.
 *   - Область: guard ведёт сбои ПОСЛЕ `app:mounted`. Сбои ДО монтирования (первая загрузка страницы) клиентский
 *     плагин отдаёт inline-скрипту `dead-load.ts` через мост `dead-load-bridge.ts`: он без HEAD-проб повторяет
 *     страницу с маркером `sdg-retry` (вторым путём, через origin, если задан cdnURL), а на втором сбое показывает
 *     экран и шлёт `retry-failed` (см. ниже). Нет моста (dev, старый HTML) — guard ведёт и их, как раньше.
 */

export const CHUNK_RELOAD_COOLDOWN_KEY = 'chunk-reload:last-reload-at'
export const CHUNK_RELOAD_ATTEMPTS_KEY = 'chunk-reload:attempts'
export const CHUNK_RELOAD_COOLDOWN_MS = 10_000
export const CHUNK_RELOAD_CIRCUIT_WINDOW_MS = 5 * 60 * 1000
export const CHUNK_RELOAD_CIRCUIT_MAX_ATTEMPTS = 3

/* Мульти-проба верификации (инцидент ai.pushka.biz 29.07, replicas>=2): в окне rolling-деплоя
 * единственная HEAD-проба 50/50 попадает в СТАРЫЙ под → build-id совпал → «деплоя нет» →
 * приложение остаётся мёртвым до ручного hard refresh. Пробуем несколько раз с паузой
 * (балансировщик раскидывает запросы по подам) и релоадим, если ХОТЬ ОДНА проба увидела
 * чужой build-id. Вероятность ложного «деплоя нет»: 50% → ~6% при 4 пробах. */
export const CHUNK_RELOAD_PROBES = 4
export const CHUNK_RELOAD_PROBE_DELAY_MS = 400

/* Detail события `app:chunk-reload-blocked` — объединение по `reason`. Событие значит: guard проглотил
 * (или не стал обрабатывать) сбой загрузки чанка/скрипта, и перезагрузки НЕ будет. Контракт в одном месте:
 * причину `unsupported-browser` шлёт не guard, а inline-скрипт (`importmap-check.ts`) до старта приложения,
 * причину `retry-failed` — другой inline-скрипт (`dead-load.ts`): сбой загрузки страницы ДО `app:mounted`
 * повторился и после автоперезагрузки с маркером `sdg-retry`. Остальные — реактивная верификация ниже.
 *
 * `error` — исходная ошибка/значение, запустившее верификацию (payload `vite:preloadError`, `reason`
 * `unhandledrejection`, `error ?? message` события `error`, ошибка `vue:error`/`app:error`, `error` из хука
 * `app:chunkError`). Ключ есть всегда, значение может быть `undefined`. `probes` — build-id каждой пробы
 * (пустая строка — проба упала или ответила без заголовка). */

/** Реактивная верификация: ни одна проба не увидела чужой build-id — чанк сломан не деплоем. */
export interface NotStaleBlockedDetail {
  reason: 'not-stale'
  error: unknown
  probes: string[]
  buildId: string
}

/** Reload хотели реактивная верификация или упавший переход, circuit breaker запретил.
 *  У перехода проб нет: `probes: []`. */
export interface CircuitBreakerBlockedDetail {
  reason: 'circuit-breaker'
  error: unknown
  probes: string[]
  buildId: string
  attempts: number
  windowMs: number
}

/** Реактивная верификация или reload упавшего перехода пропущены: идёт cooldown после reload, а чанк упал уже на НОВОЙ
 *  странице (cooldown пережил reload в sessionStorage). На странице, которая сама вызвала reload, — тишина. */
export interface CooldownBlockedDetail {
  reason: 'cooldown'
  error: unknown
  buildId: string
}

/** Реактивная верификация пропущена: у клиента нет build-id. */
export interface NoBuildIdBlockedDetail {
  reason: 'no-build-id'
  error: unknown
}

/** Inline-скрипт (bodyClose, сразу после `window.stop()`): браузер без import maps, приложение не стартует. */
export interface UnsupportedBrowserBlockedDetail {
  reason: 'unsupported-browser'
  missing: 'importmap'
}

/** Что не загрузилось при `retry-failed`: чанк страницы (динамический импорт) или entry (`<script type="module">`). */
export type RetryFailedKind = 'chunk' | 'entry'

/** Inline-скрипт `dead-load.ts` (head): страница не загрузилась до `app:mounted` и после автоперезагрузки — показан
 *  экран «Страница не загрузилась». Автоперезагрузка уже была, если в URL есть маркер `sdg-retry` либо страницу
 *  меньше cooldown'а назад открыл reload guard'а (штамп в sessionStorage). `error` — исходная ошибка/payload, если
 *  она есть (у сбоя entry её нет: событие `error` скрипта ошибки не несёт); `url` — адрес скрипта entry, который не
 *  загрузился. Приходит ровно один раз за загрузку страницы; на документе, отрендеренном на сервере (метка
 *  `data-sdg-ssr` на `<html>`), не приходит вовсе: страница читается, экрана нет. */
export interface RetryFailedBlockedDetail {
  reason: 'retry-failed'
  kind: RetryFailedKind
  error?: unknown
  url?: string
}

/** Исходы реактивной верификации — то, что `createChunkReloadGuard` шлёт через `deps.dispatchBlocked`. */
export type ChunkReloadBlockedDetail =
  | NotStaleBlockedDetail
  | CircuitBreakerBlockedDetail
  | CooldownBlockedDetail
  | NoBuildIdBlockedDetail

/** Полный detail события `app:chunk-reload-blocked` на window: исходы guard + inline-скрипты. */
export type ChunkReloadBlockedEventDetail =
  | ChunkReloadBlockedDetail
  | UnsupportedBrowserBlockedDetail
  | RetryFailedBlockedDetail

/** Имя события watchdog'а «приложение не загрузилось». */
export const LOAD_TIMEOUT_EVENT = 'app:load-timeout'

/** Стадия, на которой застала мёртвая загрузка (`LoadTimeoutDetail.stage`): `network` — не пришли ресурсы
 *  документа (есть «зависшие» критичные ресурсы ИЛИ документ ещё стримится, `readyState === 'loading'`);
 *  `boot` — всё пришло, а приложение не поднялось (ошибка старта, зависший top-level await и т.п.). */
export type LoadTimeoutStage = 'network' | 'boot'

/** Ошибка, которую inline-скрипт поймал ДО монтирования: runtime-`error` на window или `unhandledrejection`. */
export interface LoadTimeoutError {
  /** `ErrorEvent.message`; у `unhandledrejection` — `reason.message` (строка) либо `String(reason)`. До 200 символов. */
  message: string
  /** `host + pathname:line:col` из `ErrorEvent.filename`, если он есть. У `unhandledrejection` и cross-origin
   *  «Script error.» поля нет. */
  source?: string
}

/** Detail события `app:load-timeout` — приложение не смонтировалось за отведённое ВИДИМОЕ время.
 *
 *  Шлёт inline-скрипт `dead-load.ts` (head) — единственное место, где видно «приложение вообще не
 *  стартовало»: ни один обработчик сбоя не сработал, ошибок в консоли нет, а вкладка просто мёртвая.
 *  Отчёт уходит ОДИН раз за документ, в момент достижения порога, и только если приложение не смонтировалось
 *  и пользователю не был показан экран «страница не загрузилась» (для него есть своё событие `retry-failed`).
 *  На документе, отрендеренном на сервере (метка `data-sdg-ssr` на `<html>`), — только если среди зависших
 *  критичных ресурсов есть стиль: он блокирует отрисовку, и страница действительно пуста; иначе содержимое
 *  читается и без JS, и отчёта нет.
 *
 *  Время. Считается только то, что вкладка пробыла на экране: скрытая, замороженная и уснувшая вкладка
 *  счётчик не двигает, а вкладка, так и не ставшая видимой, не шлёт ничего. `timeoutMs` — порог видимого
 *  ожидания (опция модуля `loadTimeoutMs`, дефолт 45_000); `visibleMs` — сколько видимого времени накопилось к
 *  моменту отчёта (≥ `timeoutMs`); `elapsedMs` — сколько реально прошло по часам с исполнения скрипта;
 *  `hiddenMs = max(0, elapsedMs - visibleMs)` — сколько из этого вкладка была скрыта, заморожена или спала.
 *
 *  Куда смотреть. `url` — адрес страницы; `kind` — что не загрузилось, если скрипт к тому времени уже видел
 *  сбой (`chunk` | `entry`), иначе поля нет: сбоя не было, приложение просто не стартовало. Остальное — диагностика
 *  на момент отчёта:
 *   - «критичные» ресурсы документа: `link[href]` с `stylesheet` (кроме `alternate`, `disabled` и `media`,
 *     которому не отвечает `matchMedia`) и с `modulepreload`; `script[src]` кроме классических (не `module`) с
 *     `async` или `nomodule` — браузер, исполняющий module-entry, `nomodule`-скрипты не грузит, и они вечно числились
 *     бы «зависшими» (на `type="module"` атрибут `nomodule` не действует). `prefetch`/`preload`/`icon`/`preconnect`
 *     не критичны. `criticalCount` — сколько их в документе;
 *   - `pending` — «зависшие» критичные ресурсы: у абсолютного URL (`el.href`/`el.src`) нет записи в
 *     `performance.getEntriesByType('resource')` (она появляется, когда загрузка завершилась). Не больше 5,
 *     в порядке документа, каждый как `host + pathname` (без query и hash), обрезан до 120 символов;
 *     `pendingCount` — сколько их всего. Нет Resource Timing или он бросил — `pending: []`, `pendingCount: 0`;
 *   - `stage`: `network`, если есть зависшие ИЛИ `readyState === 'loading'`; иначе `boot`. `host` есть только у
 *     `network`: хост первого зависшего ресурса, а если зависших нет (документ ещё стримится) — `location.host`;
 *   - `readyState` — `document.readyState`; `online` — `navigator.onLine` (`true`, если свойства нет);
 *     `vueMounted` — в документе есть элемент с `[data-v-app]`: Vue смонтирован, но плагин guard `mounted()`
 *     так и не вызвал; `domContentLoaded` — `DOMContentLoaded` документа уже был (`false` при
 *     `readyState: 'complete'` — загрузку остановили до запуска entry, см. п. 9 в dead-load.ts);
 *   - `errors` — первые три ошибки ДО монтирования (пустой массив, если их не было). */
export interface LoadTimeoutDetail {
  reason: 'load-timeout'
  timeoutMs: number
  visibleMs: number
  hiddenMs: number
  elapsedMs: number
  url: string
  kind?: RetryFailedKind
  stage: LoadTimeoutStage
  host?: string
  readyState: string
  online: boolean
  pending: string[]
  pendingCount: number
  criticalCount: number
  vueMounted: boolean
  domContentLoaded: boolean
  errors: LoadTimeoutError[]
}

/* Поля исхода без `error`: ошибку добавляет реактивная обёртка, у poll-вердикта её нет. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type ReportBlocked = (fields: DistributiveOmit<ChunkReloadBlockedDetail, 'error'>) => void

export interface ChunkReloadDeps {
  getBuildId: () => string
  /* Reload вкладки. `path` — куда, полный путь с baseURL (как `reloadNuxtApp({ path })`): цель упавшего перехода.
     Без него — текущая страница. */
  reload: (path?: string) => void
  fetchServerBuildId: (path: string, attempt?: number) => Promise<string>
  now: () => number
  /* Пауза между пробами; инъектится в тестах. По умолчанию — реальный setTimeout. */
  sleep?: (ms: number) => Promise<void>
  storage: Pick<Storage, 'getItem' | 'setItem'>
  /* Исход «reload не случится» реактивной верификации; poll не вызывает (см. шапку файла). */
  dispatchBlocked: (detail: ChunkReloadBlockedDetail) => void
}

export interface ChunkReloadGuard {
  verifyAndReload: (path?: string, error?: unknown) => Promise<void>
  verifyConvergedAndReload: (path?: string) => Promise<void>
  handleStaleChunkError: (err: unknown, path?: string) => void
  handleFailedNavigation: (err: unknown, target: string) => void
}

function defaultSleep(ms: number): Promise<void> {
  // oxlint-disable-next-line promise/avoid-new -- Promise.withResolvers (ES2024) нет в iOS < 17.4 (Sentry kp-modmb-com-16), другого способа обернуть setTimeout нет
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function createChunkReloadGuard(deps: ChunkReloadDeps): ChunkReloadGuard {
  let verifyInFlight = false
  /* Когда эта страница вызвала reload (`deps.now()`), `null` — не вызывала. До выгрузки её cooldown — не повод для
     `cooldown`, а вердикт серии проб, начатой до reload, уже не нужен (см. шапку файла). Не вечный флаг: если reload
     не состоялся (пользователь отменил `beforeunload`), после cooldown страница снова лечится как обычно. */
  let reloadRequestedAt: number | null = null

  /* Reload вкладки этой страницей: штамп cooldown'а, отметка времени, сам reload — на `target` (цель упавшего
     перехода) или текущую страницу. */
  function requestReload(target?: string): void {
    markReloadNow()
    reloadRequestedAt = deps.now()
    if (target === undefined) {
      deps.reload()
    } else {
      deps.reload(target)
    }
  }

  function inCooldown(): boolean {
    const raw = deps.storage.getItem(CHUNK_RELOAD_COOLDOWN_KEY)
    const last = raw ? Number(raw) : 0
    return Number.isFinite(last) && deps.now() - last < CHUNK_RELOAD_COOLDOWN_MS
  }

  function markReloadNow(): void {
    deps.storage.setItem(CHUNK_RELOAD_COOLDOWN_KEY, String(deps.now()))
  }

  function recordAttemptAndCount(): number {
    const now = deps.now()
    const raw = deps.storage.getItem(CHUNK_RELOAD_ATTEMPTS_KEY)
    let existing: number[] = []
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          existing = parsed.filter((t): t is number => typeof t === 'number' && Number.isFinite(t))
        }
      } catch {
        existing = []
      }
    }
    const fresh = existing.filter((t) => now - t < CHUNK_RELOAD_CIRCUIT_WINDOW_MS)
    fresh.push(now)
    deps.storage.setItem(CHUNK_RELOAD_ATTEMPTS_KEY, JSON.stringify(fresh))
    return fresh.length
  }

  /* Серия проб с паузой. `stopOnMismatch` — реактивный режим: первый чужой id решает, дальше не
     ходим. Иначе собираем все пробы для вердикта о схождении флота. Упавшая/пустая проба — ''. */
  async function collectProbes(path: string, stopOnMismatch: boolean, currentBuildId: string): Promise<string[]> {
    const sleep = deps.sleep ?? defaultSleep
    async function probe(attempt: number, seen: string[]): Promise<string[]> {
      let serverBuildId = ''
      try {
        serverBuildId = await deps.fetchServerBuildId(path, attempt)
      } catch {
        serverBuildId = ''
      }
      const collected = [...seen, serverBuildId]
      if (stopOnMismatch && serverBuildId && serverBuildId !== currentBuildId) {
        return collected
      }
      if (attempt + 1 >= CHUNK_RELOAD_PROBES) {
        return collected
      }
      await sleep(CHUNK_RELOAD_PROBE_DELAY_MS)
      return probe(attempt + 1, collected)
    }
    return probe(0, [])
  }

  /* Общий каркас обоих вердиктов: пустой buildId, cooldown, single-flight, circuit breaker.
     `reportBlocked` — только у реактивного вердикта: каждый исход «reload не случится» сообщается
     наружу; `verifyInFlight`-пропуск не сообщается (свой исход отправит идущая верификация). */
  async function verify(
    path: string,
    decide: (probes: string[], currentBuildId: string) => boolean,
    stopOnMismatch: boolean,
    reportBlocked?: ReportBlocked,
  ): Promise<void> {
    const currentBuildId = deps.getBuildId()
    if (!currentBuildId) {
      reportBlocked?.({ reason: 'no-build-id' })
      return
    }
    if (inCooldown()) {
      if (reloadRequestedAt === null) {
        reportBlocked?.({ reason: 'cooldown', buildId: currentBuildId })
      }
      return
    }
    if (verifyInFlight) {
      return
    }

    const startedAt = deps.now()
    verifyInFlight = true
    try {
      const probes = await collectProbes(path, stopOnMismatch, currentBuildId)
      /* Пока шли пробы, эта страница уже вызвала reload — упавший переход того же сбоя (`handleFailedNavigation`):
         вердикт уходящей страницы не нужен — ни события, ни второго reload. */
      if (reloadRequestedAt !== null && reloadRequestedAt >= startedAt) {
        return
      }
      if (!decide(probes, currentBuildId)) {
        reportBlocked?.({ reason: 'not-stale', probes, buildId: currentBuildId })
        return
      }

      const attempts = recordAttemptAndCount()
      if (attempts > CHUNK_RELOAD_CIRCUIT_MAX_ATTEMPTS) {
        reportBlocked?.({
          reason: 'circuit-breaker',
          probes,
          buildId: currentBuildId,
          attempts,
          windowMs: CHUNK_RELOAD_CIRCUIT_WINDOW_MS,
        })
        return
      }

      requestReload()
    } finally {
      verifyInFlight = false
    }
  }

  function verifyAndReload(path: string, error: unknown): Promise<void> {
    return verify(
      path,
      (probes, currentBuildId) => probes.some((id) => id !== '' && id !== currentBuildId),
      true,
      (fields) => {
        deps.dispatchBlocked({ ...fields, error })
      },
    )
  }

  function verifyConvergedAndReload(path = ''): Promise<void> {
    return verify(
      path,
      (probes, currentBuildId) => {
        const [first] = probes
        return Boolean(first) && first !== currentBuildId && probes.every((id) => id === first)
      },
      false,
    )
  }

  function handleStaleChunkError(err: unknown, path = ''): void {
    if (isStaleChunkError(err)) {
      void verifyAndReload(path, err)
    }
  }

  function handleFailedNavigation(err: unknown, target: string): void {
    if (!isStaleChunkError(err)) {
      return
    }
    const buildId = deps.getBuildId()
    if (inCooldown()) {
      if (reloadRequestedAt === null) {
        deps.dispatchBlocked({ reason: 'cooldown', error: err, buildId })
      }
      return
    }
    const attempts = recordAttemptAndCount()
    if (attempts > CHUNK_RELOAD_CIRCUIT_MAX_ATTEMPTS) {
      deps.dispatchBlocked({
        reason: 'circuit-breaker',
        error: err,
        probes: [],
        buildId,
        attempts,
        windowMs: CHUNK_RELOAD_CIRCUIT_WINDOW_MS,
      })
      return
    }
    requestReload(withRetryMarker(target, 'chunk'))
  }

  return {
    verifyAndReload: (path?: string, error?: unknown) => verifyAndReload(path ?? '', error),
    verifyConvergedAndReload: (path?: string) => verifyConvergedAndReload(path ?? ''),
    handleStaleChunkError: (err: unknown, path?: string) => {
      handleStaleChunkError(err, path ?? '')
    },
    handleFailedNavigation: (err: unknown, target: string) => {
      handleFailedNavigation(err, target)
    },
  }
}
