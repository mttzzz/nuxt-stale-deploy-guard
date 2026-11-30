import { describe, expect, it } from 'vitest'

import {
  type CacheKind,
  type CachePaths,
  createCachePolicy,
  NO_STORE_HTML,
  resolveCacheControl,
} from '../../src/runtime/cache-policy'

/*
 * Политика Cache-Control (cache-policy.ts): вид пути по шаблонам опций и значение заголовка. Проводка с хуками Nitro —
 * nitro-plugin.test.ts, настоящий сервер — e2e (cache-headers.test.ts, handler-headers.test.ts).
 */

const DEFAULTS: CachePaths = {
  htmlPaths: ['/**'],
  immutablePaths: ['/_nuxt/**'],
  apiPaths: ['/api/**'],
  serviceWorkerPath: '/service-worker.js',
}

function kindOf(pathname: string, paths: Partial<CachePaths> = {}): CacheKind | undefined {
  return createCachePolicy({ ...DEFAULTS, ...paths })(pathname)
}

describe('createCachePolicy — опции по умолчанию', () => {
  it.each([
    ['/', 'html'],
    ['/chat/abc', 'html'],
    ['/api', 'api'],
    ['/api/', 'api'],
    ['/api/files/key', 'api'],
    ['/_nuxt', 'immutable'],
    ['/_nuxt/entry.js', 'immutable'],
    ['/_nuxt/fonts/manrope.woff2', 'immutable'],
    ['/service-worker.js', 'serviceWorker'],
  ] as const)('%s → %s', (pathname, expected) => {
    expect(kindOf(pathname)).toBe(expected)
  })

  it.each([
    ['/apix', 'html'],
    ['/api-docs/a', 'html'],
    ['/_nuxtx/a.js', 'html'],
    ['/service-worker.json', 'html'],
    ['/service-worker.js/x', 'html'],
  ] as const)('%s не путает префикс: %s', (pathname, expected) => {
    expect(kindOf(pathname)).toBe(expected)
  })
})

describe('createCachePolicy — самый конкретный шаблон, как у routeRules', () => {
  it('более глубокий шаблон сильнее: /api/v2/** → html поверх /api/**, а /api/v1 остаётся api', () => {
    const paths = { htmlPaths: ['/**', '/api/v2/**'] }

    expect(kindOf('/api/v2/page', paths)).toBe('html')
    expect(kindOf('/api/v2', paths)).toBe('html')
    expect(kindOf('/api/v1/page', paths)).toBe('api')
  })

  it('литеральный путь сильнее шаблона: /api/health → html поверх /api/**', () => {
    expect(kindOf('/api/health', { htmlPaths: ['/**', '/api/health'] })).toBe('html')
    expect(kindOf('/api/health/deep', { htmlPaths: ['/**', '/api/health'] })).toBe('api')
  })

  it('конкретнее и точный путь, и шаблон одной глубины: литерал сильнее *', () => {
    const paths = { apiPaths: ['/files/*'], immutablePaths: ['/files/static'] }

    expect(kindOf('/files/static', paths)).toBe('immutable')
    expect(kindOf('/files/other', paths)).toBe('api')
  })

  it('равная конкретность — побеждает опция, перечисленная позже: html < immutable < api < service worker', () => {
    expect(kindOf('/x', { htmlPaths: ['/x'], immutablePaths: ['/x'] })).toBe('immutable')
    expect(kindOf('/x', { immutablePaths: ['/x'], apiPaths: ['/x'] })).toBe('api')
    expect(kindOf('/x', { apiPaths: ['/x'], serviceWorkerPath: '/x' })).toBe('serviceWorker')
  })

  it('порядок шаблонов внутри одной опции на результат не влияет', () => {
    expect(kindOf('/api/v2/a', { htmlPaths: ['/api/v2/**', '/**'] })).toBe('html')
    expect(kindOf('/api/v2/a', { htmlPaths: ['/**', '/api/v2/**'] })).toBe('html')
  })
})

describe('createCachePolicy — синтаксис шаблонов', () => {
  it.each([
    ['/a/b', true],
    ['/a/b/c', true],
    ['/a', true],
    ['/a2', false],
  ])('/a/** на %s: %s', (pathname, matches) => {
    expect(kindOf(pathname, { htmlPaths: [], apiPaths: ['/a/**'] })).toBe(matches ? 'api' : undefined)
  })

  it.each([
    ['/blog/a', true],
    ['/blog/a/b', false],
    ['/blog', false],
  ])('/blog/* — ровно один сегмент: %s → %s', (pathname, matches) => {
    expect(kindOf(pathname, { htmlPaths: [], apiPaths: ['/blog/*'] })).toBe(matches ? 'api' : undefined)
  })

  it.each([
    ['/users/42', true],
    ['/users/42/posts', false],
    ['/users', false],
  ])('/users/:id — один сегмент: %s → %s', (pathname, matches) => {
    expect(kindOf(pathname, { htmlPaths: [], apiPaths: ['/users/:id'] })).toBe(matches ? 'api' : undefined)
  })

  it.each([
    ['/files/a.js', true],
    ['/files/.js', true],
    ['/files/a.css', false],
    ['/files/dir/a.js', false],
    ['/files/aXjs', false],
  ])('/files/*.js — звёздочка внутри сегмента, точка литеральная: %s → %s', (pathname, matches) => {
    expect(kindOf(pathname, { htmlPaths: [], apiPaths: ['/files/*.js'] })).toBe(matches ? 'api' : undefined)
  })

  it('/** с серединой: /a/**/b совпадает с /a/b и с /a/x/y/b', () => {
    const paths = { htmlPaths: [], apiPaths: ['/a/**/b'] }

    expect(kindOf('/a/b', paths)).toBe('api')
    expect(kindOf('/a/x/y/b', paths)).toBe('api')
    expect(kindOf('/a/x/y/c', paths)).toBeUndefined()
  })

  it('корень: шаблон / — только корень', () => {
    expect(kindOf('/', { htmlPaths: ['/'], apiPaths: [] })).toBe('html')
    expect(kindOf('/a', { htmlPaths: ['/'], apiPaths: [] })).toBeUndefined()
  })

  it('спецсимволы регулярных выражений в шаблоне — литералы', () => {
    expect(kindOf('/a+b(1)', { htmlPaths: [], apiPaths: ['/a+b(1)'] })).toBe('api')
    expect(kindOf('/aab(1)', { htmlPaths: [], apiPaths: ['/a+b(1)'] })).toBeUndefined()
  })

  it('путь вне всех шаблонов → undefined', () => {
    expect(kindOf('/other', { htmlPaths: [], immutablePaths: [], apiPaths: [] })).toBeUndefined()
  })
})

describe('resolveCacheControl', () => {
  const BASE = { kind: undefined, status: 200, hasCacheControl: false, acceptsHtml: false } as const

  it.each([
    ['api', 'no-store'],
    ['immutable', 'public, max-age=31536000, immutable'],
    ['html', 'no-cache, must-revalidate'],
    ['serviceWorker', 'no-cache, no-store, must-revalidate'],
  ] as const)('%s без своего заголовка → значение по умолчанию', (kind, expected) => {
    expect(resolveCacheControl({ ...BASE, kind })).toBe(expected)
  })

  it.each(['api', 'immutable', 'html', 'serviceWorker'] as const)(
    '%s со своим Cache-Control у ответа → не трогать',
    (kind) => {
      expect(resolveCacheControl({ ...BASE, kind, hasCacheControl: true })).toBeUndefined()
    },
  )

  it.each([
    [301, true],
    [304, true],
    [399, true],
    [400, false],
    [404, false],
    [500, false],
  ])('статус %i: значение по умолчанию — %s', (status, set) => {
    for (const kind of ['api', 'immutable', 'html', 'serviceWorker'] as const) {
      expect(resolveCacheControl({ ...BASE, kind, status }) !== undefined).toBe(set)
    }
  })

  it('путь вне шаблонов → не трогать', () => {
    expect(resolveCacheControl(BASE)).toBeUndefined()
  })

  it.each([
    ['api', 200, false],
    ['api', 200, true],
    ['immutable', 200, true],
    ['html', 404, false],
    ['html', 500, true],
    [undefined, 200, false],
  ] as const)('Accept: text/html (%s, статус %i, свой заголовок: %s) → no-store поверх всего', (kind, status, own) => {
    expect(resolveCacheControl({ kind, status, hasCacheControl: own, acceptsHtml: true })).toBe(NO_STORE_HTML)
  })
})
