import { afterEach, describe, expect, it } from 'vitest'

import { DEAD_LOAD_SCRIPT } from '../../src/runtime/dead-load'
import { hasRetryMarker, RETRY_MARKER_KEY, withRetryMarker } from '../../src/runtime/retry-marker'
import { closePages, createPage, requireScreen } from './helpers/dead-load-page'

/*
 * Маркер повтора страницы `sdg-retry`: один контракт для inline-скрипта (ставит и читает маркер), guard'а (ставит на цель
 * reload упавшего перехода) и серверного плагина (по маркеру в запросе документа отдаёт страницу вторым путём).
 */

afterEach(closePages)

describe('RETRY_MARKER_KEY', () => {
  it('ключ — литерал `sdg-retry`, как в тексте inline-скрипта (там строка, а не импорт)', () => {
    expect(RETRY_MARKER_KEY).toBe('sdg-retry')
    expect(DEAD_LOAD_SCRIPT).toContain(`var MARKER = '${RETRY_MARKER_KEY}';`)
  })
})

const SEARCHES: [string, string, boolean][] = [
  ['значение chunk', '?sdg-retry=chunk', true],
  ['значение entry', '?sdg-retry=entry', true],
  ['постороннее значение', '?sdg-retry=foo', true],
  ['пустое значение', '?sdg-retry=', true],
  ['ключ без значения', '?sdg-retry', true],
  ['маркер не первый параметр', '?x=1&sdg-retry=chunk&y=2', true],
  ['маркер последний', '?x=1&sdg-retry=chunk', true],
  ['без ведущего «?»', 'x=1&sdg-retry=chunk', true],
  ['пустой query', '', false],
  ['только «?»', '?', false],
  ['других параметров нет', '?x=1&y=2', false],
  ['похожий ключ с префиксом (x-sdg-retry)', '?x-sdg-retry=1', false],
  ['похожий ключ с суффиксом (sdg-retry-x)', '?sdg-retry-x=1', false],
  ['текст маркера — в значении чужого параметра', '?x=sdg-retry', false],
]

describe('hasRetryMarker', () => {
  it.each(SEARCHES)('%s: %s', (_name, search, expected) => {
    expect(hasRetryMarker(search)).toBe(expected)
  })

  it.each(SEARCHES.filter(([, search]) => search.startsWith('?')))(
    'сервер и inline-скрипт читают маркер одинаково: %s (%s)',
    (_name, search, expected) => {
      const page = createPage({ url: `https://app.example.com/a${search}` })
      page.run()
      page.preloadError(new TypeError('Failed to fetch dynamically imported module: /_nuxt/a.js'))

      /* Маркер есть → скрипт сразу рисует экран «не загрузилась»; маркера нет → автоповтор (оверлей `loading`). */
      expect(requireScreen(page).dataset.sdgState).toBe(expected ? 'failed' : 'loading')
      expect(hasRetryMarker(search)).toBe(expected)
    },
  )
})

describe('withRetryMarker', () => {
  it.each([
    ['без query и hash', '/updates', '/updates?sdg-retry=chunk'],
    ['query остаётся, маркер — в конце query', '/updates?tab=all&y=a%20b', '/updates?tab=all&y=a%20b&sdg-retry=chunk'],
    ['hash остаётся ПОСЛЕ маркера', '/updates#top', '/updates?sdg-retry=chunk#top'],
    ['query и hash', '/a/b?x=1#sec?not=query', '/a/b?x=1&sdg-retry=chunk#sec?not=query'],
    ['пустой query («?» без параметров)', '/a?', '/a?sdg-retry=chunk'],
    ['query кончается на «&»', '/a?x=1&', '/a?x=1&sdg-retry=chunk'],
    ['похожий ключ — не маркер', '/a?x-sdg-retry=1', '/a?x-sdg-retry=1&sdg-retry=chunk'],
    ['полный адрес с портом', 'http://localhost:3000/p?q=1', 'http://localhost:3000/p?q=1&sdg-retry=chunk'],
    ['пустая строка', '', '?sdg-retry=chunk'],
  ])('%s', (_name, target, expected) => {
    expect(withRetryMarker(target, 'chunk')).toBe(expected)
  })

  it.each([
    ['значение chunk', '/a?sdg-retry=chunk'],
    ['значение entry — не меняется', '/a?sdg-retry=entry&x=1#top'],
    ['ключ без значения', '/a?x=1&sdg-retry'],
    ['пустое значение', '/a?sdg-retry=&x=1'],
  ])('маркер уже есть — адрес без изменений, без дубля: %s', (_name, target) => {
    expect(withRetryMarker(target, 'chunk')).toBe(target)
  })

  it('маркер только в hash — не маркер: ставится в query', () => {
    expect(withRetryMarker('/a#/x?sdg-retry=entry', 'chunk')).toBe('/a?sdg-retry=chunk#/x?sdg-retry=entry')
  })

  it('значение маркера — переданный kind', () => {
    expect(withRetryMarker('/a', 'entry')).toBe('/a?sdg-retry=entry')
  })

  it('та же сборка адреса, что у автоповтора inline-скрипта (retryUrl)', () => {
    for (const path of ['/invite/abc', '/invite/abc?x=1', '/invite/abc#top', '/invite/abc?x=1#top', '/a?']) {
      const page = createPage({ url: `https://app.example.com${path}` })
      page.run()
      page.preloadError(new TypeError('Failed to fetch dynamically imported module: /_nuxt/a.js'))

      expect(page.replace).toHaveBeenCalledExactlyOnceWith(withRetryMarker(`https://app.example.com${path}`, 'chunk'))
    }
  })
})
