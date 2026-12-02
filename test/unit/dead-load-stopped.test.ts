import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CHUNK_RELOAD_COOLDOWN_KEY, type LoadTimeoutDetail } from '../../src/runtime/chunk-reload-guard'
import { DEAD_LOAD_GLOBAL } from '../../src/runtime/dead-load-bridge'
import {
  closePages,
  createPage,
  expectNothingHappened,
  LOAD_ERROR,
  type Page,
  type PageOptions,
  requireScreen,
  scriptWithTimeout,
} from './helpers/dead-load-page'

/*
 * Остановленная загрузка (Sentry KP-MODMB-COM-1N): загрузку документа оборвали после inline-скрипта, но до запуска
 * entry — `readyState` стал `complete` (`readystatechange`), а `DOMContentLoaded` не пришёл и не придёт: deferred
 * `<script type="module">` не исполнится никогда, ошибок нет. Скрипт повторяет такую страницу ОДИН раз — в момент, когда
 * вкладка СТАНОВИТСЯ видимой (`visibilitychange`, `pageshow` из bfcache), с маркером `sdg-retry=stopped`. Сразу на
 * видимой вкладке не повторяет: «Стоп» мог нажать человек. Не повторяет на уходящем документе: навигация из страницы
 * в Chromium обрывает загрузку старого документа сразу, после `beforeunload`. Исполняем настоящий текст скрипта в
 * happy-dom; жизненный цикл документа (readyState, DOMContentLoaded, видимость) ведёт тест.
 */

const NOW = Date.parse('2026-12-02T09:20:00Z')
const RETRY_URL = 'https://app.example.com/invite/abc?x=1&sdg-retry=stopped#top'
const TIMEOUT_MS = 30_000

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(async () => {
  vi.useRealTimers()
  await closePages()
})

/* Фоновая вкладка (как в KP-MODMB-COM-1N), скрипт исполнен. */
function startHidden(options: PageOptions = {}): Page {
  const page = createPage({ visibility: 'hidden', ...options })
  page.run()
  return page
}

function bridgeOf(page: Page) {
  return Reflect.get(page.window, DEAD_LOAD_GLOBAL) as { handled: () => boolean; takenOver?: boolean }
}

describe('остановленная загрузка — один повтор, когда вкладка становится видимой', () => {
  it('фоновая вкладка: пока скрыта — ничего; стала видимой → оверлей «Загружаем страницу…» и replace с sdg-retry=stopped', () => {
    const page = startHidden()
    page.stopLoading()
    expectNothingHappened(page)

    page.setVisibility('visible')

    expect(page.replace).toHaveBeenCalledExactlyOnceWith(RETRY_URL)
    expect(requireScreen(page).dataset.sdgState).toBe('loading')
    expect(page.details).toEqual([])
    expect(bridgeOf(page).handled()).toBe(true)
  })

  it('повтор один: следующие возвраты во вкладку и pageshow из bfcache его не повторяют', () => {
    const page = startHidden()
    page.stopLoading()
    page.setVisibility('visible')
    page.setVisibility('hidden')
    page.setVisibility('visible')
    page.pageShow(true)

    expect(page.replace).toHaveBeenCalledOnce()
    expect(page.document.querySelectorAll('[data-sdg-dead-load]')).toHaveLength(1)
  })

  it('видимая вкладка: «Стоп» мог нажать человек — сразу не повторяем; ушёл с вкладки и вернулся → повтор', () => {
    const page = createPage()
    page.run()
    page.stopLoading()
    expectNothingHappened(page)

    page.setVisibility('hidden')
    expectNothingHappened(page)

    page.setVisibility('visible')
    expect(page.replace).toHaveBeenCalledExactlyOnceWith(RETRY_URL)
  })

  it('loadTimeoutMs: 0 (watchdog выключен) — повтор работает всё равно', () => {
    const page = startHidden({ script: scriptWithTimeout(0) })
    page.stopLoading()
    page.setVisibility('visible')

    expect(page.replace).toHaveBeenCalledExactlyOnceWith(RETRY_URL)
  })
})

describe('это не остановленная загрузка — повтора нет', () => {
  it('DOMContentLoaded был до complete: загрузка дошла до конца', () => {
    const page = startHidden()
    page.domContentLoaded()
    page.setReadyState('complete', { event: true })
    page.setVisibility('visible')

    expectNothingHappened(page)
  })

  it('readyState interactive без DOMContentLoaded (документ ждёт модули): ещё грузится', () => {
    const page = startHidden()
    page.setReadyState('interactive', { event: true })
    page.setVisibility('visible')

    expectNothingHappened(page)
  })

  it('навигация из страницы: beforeunload, затем complete без DOMContentLoaded — документ уходит, а не остановлен', () => {
    const page = startHidden()
    page.leave('beforeunload')
    page.stopLoading()
    page.setVisibility('visible')

    expectNothingHappened(page)
  })

  it('уходящий документ (pagehide после остановки) не повторяется; pageshow из bfcache снимает пометку → повтор', () => {
    const page = startHidden()
    page.stopLoading()
    page.leave('pagehide')
    page.setVisibility('visible')
    expectNothingHappened(page)

    page.pageShow(true)
    expect(page.replace).toHaveBeenCalledExactlyOnceWith(RETRY_URL)
  })

  it('pageshow без persisted (не из bfcache) пометку «уходит» не снимает', () => {
    const page = startHidden()
    page.stopLoading()
    page.leave('beforeunload')
    page.pageShow(false)
    page.setVisibility('visible')

    expectNothingHappened(page)
  })
})

describe('повтор уже потрачен или не нужен', () => {
  it('приложение смонтировалось (mounted) — наблюдение снято, повтора нет', () => {
    const page = startHidden()
    page.mounted()
    page.stopLoading()
    page.setVisibility('visible')

    expectNothingHappened(page)
  })

  it('в URL уже есть sdg-retry — повтора нет, watchdog отчитается: domContentLoaded false, readyState complete', () => {
    const page = startHidden({
      url: 'https://app.example.com/invite/abc?sdg-retry=stopped',
      script: scriptWithTimeout(TIMEOUT_MS),
    })
    page.stopLoading()
    page.setVisibility('visible')
    expectNothingHappened(page)

    vi.advanceTimersByTime(TIMEOUT_MS)
    expect(page.timeouts).toHaveLength(1)
    expect(page.timeouts[0] as LoadTimeoutDetail).toMatchObject({
      stage: 'boot',
      readyState: 'complete',
      domContentLoaded: false,
      vueMounted: false,
      errors: [],
    })
  })

  it("страницу только что открыл reload guard'а (штамп моложе cooldown) — автоповтор потрачен", () => {
    const page = createPage({ visibility: 'hidden' })
    page.window.sessionStorage.setItem(CHUNK_RELOAD_COOLDOWN_KEY, String(NOW - 300))
    page.run()
    page.stopLoading()
    page.setVisibility('visible')

    expectNothingHappened(page)
  })

  it('сбой уже обработан (автоповтор chunk) — остановленная загрузка второго повтора не даёт', () => {
    const page = startHidden()
    page.preloadError(LOAD_ERROR)
    page.stopLoading()
    page.setVisibility('visible')

    expect(page.replace).toHaveBeenCalledExactlyOnceWith('https://app.example.com/invite/abc?x=1&sdg-retry=chunk#top')
  })

  it('экран «браузер без import maps» (takenOver): остановку сделал он сам — повтора нет', () => {
    const page = startHidden()
    bridgeOf(page).takenOver = true
    page.stopLoading()
    page.setVisibility('visible')

    expectNothingHappened(page)
  })

  it('SSR-документ (data-sdg-ssr): содержимое читается без JS — повтора нет', () => {
    const page = startHidden({ ssr: true })
    page.stopLoading()
    page.setVisibility('visible')

    expectNothingHappened(page)
  })

  it('location.replace бросил — документ не помечен пережившим сбой, оверлея нет, watchdog отчитается', () => {
    const page = startHidden({ replaceThrows: true, script: scriptWithTimeout(TIMEOUT_MS) })
    page.stopLoading()
    page.setVisibility('visible')

    expect(page.replace).toHaveBeenCalledOnce()
    expect(bridgeOf(page).handled()).toBe(false)
    expect(page.document.querySelector('[data-sdg-dead-load]')).toBeNull()
    vi.advanceTimersByTime(TIMEOUT_MS)
    expect(page.timeouts).toHaveLength(1)
  })
})
