import { afterEach, describe, expect, it } from 'vitest'

import { DEAD_LOAD_SCRIPT } from '../../src/runtime/dead-load'
import { DEAD_LOAD_GLOBAL } from '../../src/runtime/dead-load-bridge'
import { isStaleChunkMessage, STALE_CHUNK_PATTERNS } from '../../src/runtime/stale-chunk'
import {
  closePages,
  createPage,
  expectNothingHappened,
  LOAD_ERROR,
  type Page,
  requireScreen,
  screenOf,
} from './helpers/dead-load-page'

/*
 * Inline-скрипт «мёртвая первая загрузка» обрабатывает `vite:preloadError` только для сбоя ЗАГРУЗКИ чанка (Sentry
 * AI-PUSHKA-BIZ-8Q: Safari 17.5, модуль shiki при ИСПОЛНЕНИИ бросил `.bytes is not a function`, Vite прислал его в то же
 * событие — и скрипт перезагружал страницу, а на повторе рисовал «Страница не загрузилась» из-за ошибки, которую
 * перезагрузка не лечит). Фильтр — те же шаблоны, что у клиентского плагина (`STALE_CHUNK_PATTERNS`), вшитые в текст
 * скрипта: равенство закреплено ниже. Остальное поведение скрипта — dead-load.test.ts.
 */

afterEach(closePages)

const LOAD_FAILURES: [string, unknown][] = [
  ['Chrome: Failed to fetch dynamically imported module', LOAD_ERROR],
  [
    'Firefox: error loading dynamically imported module',
    new TypeError('error loading dynamically imported module: https://cdn.example.com/_nuxt/a.js'),
  ],
  ['Safari: Importing a module script failed', new TypeError('Importing a module script failed.')],
  ["vue-router: Couldn't resolve component", new Error('Couldn\'t resolve component "default" at "/invite"')],
  ['Vite: Unable to preload CSS', new Error('Unable to preload CSS for https://cdn.example.com/_nuxt/invite.css')],
  ['payload — строка с текстом сбоя', 'Failed to fetch dynamically imported module: /_nuxt/a.js'],
  ['payload — объект с message (ошибка из другого окна)', { message: 'Importing a module script failed.' }],
]

const EXECUTION_ERRORS: [string, unknown][] = [
  ['Safari 17.5, shiki: .bytes is not a function', new TypeError('e.bytes is not a function')],
  [
    'производная ошибка (reading instantiator)',
    new TypeError("Cannot read properties of undefined (reading 'instantiator')"),
  ],
  ['import map не разобран (#entry)', new TypeError('Module specifier, \'#entry\' does not start with "/"')],
  ['произвольная ошибка', new Error('boom')],
  ['payload — строка без сбоя загрузки', 'boom'],
  ['payload — объект без message', { code: 'VITE_PRELOAD_ERROR' }],
  ['payload — число', 42],
  ['payload — null', null],
  ['payload нет вовсе', undefined],
]

function bridgeOf(page: Page) {
  return Reflect.get(page.window, DEAD_LOAD_GLOBAL) as {
    handled: () => boolean
    fail: (kind: string, error?: unknown) => void
  }
}

describe('vite:preloadError — сбой загрузки чанка обрабатывается', () => {
  it.each(LOAD_FAILURES)('%s → оверлей «Загружаем страницу…» и location.replace с маркером', (_name, payload) => {
    const page = createPage()
    page.run()

    page.preloadError(payload)

    expect(requireScreen(page).dataset.sdgState).toBe('loading')
    expect(page.replace).toHaveBeenCalledExactlyOnceWith('https://app.example.com/invite/abc?x=1&sdg-retry=chunk#top')
    expect(bridgeOf(page).handled()).toBe(true)
  })

  it.each(LOAD_FAILURES)('%s → на URL с маркером экран «не загрузилась» и одно retry-failed', (_name, payload) => {
    const page = createPage({ url: 'https://app.example.com/a?sdg-retry=chunk' })
    page.run()

    page.preloadError(payload)

    expect(requireScreen(page).dataset.sdgState).toBe('failed')
    expect(page.details).toEqual([{ reason: 'retry-failed', kind: 'chunk', error: payload }])
  })
})

describe('vite:preloadError — ошибка ИСПОЛНЕНИЯ модуля пропускается', () => {
  it.each(EXECUTION_ERRORS)('%s → ни оверлея, ни replace, ни события; документ не «пережил сбой»', (_name, payload) => {
    const page = createPage()
    page.run()

    page.preloadError(payload)

    expectNothingHappened(page)
    expect(bridgeOf(page).handled()).toBe(false)
  })

  it.each(EXECUTION_ERRORS)(
    '%s → на URL с маркером тоже тишина: экрана «не загрузилась» и retry-failed нет',
    (_name, payload) => {
      const page = createPage({ url: 'https://app.example.com/a?sdg-retry=chunk' })
      page.run()

      page.preloadError(payload)

      expectNothingHappened(page)
      expect(bridgeOf(page).handled()).toBe(false)
    },
  )

  it('пропущенная ошибка не расходует единственный сбой документа: настоящий сбой загрузки после неё обрабатывается', () => {
    const page = createPage()
    page.run()

    page.preloadError(new TypeError('e.bytes is not a function'))
    expect(screenOf(page)).toBeNull()
    page.preloadError(LOAD_ERROR)

    expect(page.replace).toHaveBeenCalledExactlyOnceWith('https://app.example.com/invite/abc?x=1&sdg-retry=chunk#top')
    expect(requireScreen(page).dataset.sdgState).toBe('loading')
  })

  it('мост fail("chunk", error) фильтру не подчиняется: плагин отбирает ошибки сам (isStaleChunkError) до вызова', () => {
    const page = createPage({ url: 'https://app.example.com/a?sdg-retry=chunk' })
    page.run()
    const error = new Error('boom')

    bridgeOf(page).fail('chunk', error)

    expect(page.details).toEqual([{ reason: 'retry-failed', kind: 'chunk', error }])
  })
})

describe('шаблоны в тексте скрипта — те же, что STALE_CHUNK_PATTERNS', () => {
  it('в скрипт вшиты пары [source, flags] всех шаблонов, по порядку', () => {
    const literal = /var STALE_PATTERNS = (?<list>\[.*\]);/u.exec(DEAD_LOAD_SCRIPT)?.groups?.list
    expect(literal, 'var STALE_PATTERNS не найден в тексте скрипта').toBeDefined()

    expect(JSON.parse(literal!)).toEqual(STALE_CHUNK_PATTERNS.map((pattern) => [pattern.source, pattern.flags]))
  })

  it('на любом сообщении скрипт реагирует ровно так же, как isStaleChunkMessage', () => {
    const corpus = [
      ...STALE_CHUNK_PATTERNS.map((pattern) => `x ${pattern.source.replaceAll('\\', '')} y`),
      ...STALE_CHUNK_PATTERNS.map((pattern) => pattern.source.toUpperCase().replaceAll('\\', '')),
      ...LOAD_FAILURES.map(([, payload]) =>
        typeof payload === 'string' ? payload : ((payload as Error).message ?? ''),
      ),
      ...EXECUTION_ERRORS.map(([, payload]) => (payload instanceof Error ? payload.message : String(payload))),
      '',
    ]

    for (const message of corpus) {
      const page = createPage()
      page.run()
      page.preloadError(new TypeError(message))

      expect(page.replace.mock.calls.length > 0, `сообщение: ${message}`).toBe(isStaleChunkMessage(message))
    }
  })

  it('браузер без поддержки флага `u` в RegExp: шаблоны собираются без него, фильтр работает', () => {
    const NativeRegExp = RegExp
    let unicodeFlagRejected = 0
    class LegacyRegExp extends NativeRegExp {
      constructor(source: string | RegExp, flags?: string) {
        if (flags?.includes('u')) {
          unicodeFlagRejected++
          throw new SyntaxError(`Invalid flags supplied to RegExp constructor '${flags}'`)
        }
        super(source, flags)
      }
    }
    const page = createPage()
    Object.defineProperty(page.window, 'RegExp', { value: LegacyRegExp, configurable: true, writable: true })
    page.run()

    page.preloadError(new TypeError('e.bytes is not a function'))
    expect(screenOf(page)).toBeNull()
    page.preloadError(LOAD_ERROR)

    expect(unicodeFlagRejected, 'подмена RegExp не дошла до скрипта').toBeGreaterThan(0)
    expect(page.replace).toHaveBeenCalledOnce()
  })
})
