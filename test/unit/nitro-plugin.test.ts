import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import plugin from '../../src/runtime/server/plugin'
import { runtimeConfigStub } from './stubs/server-runtime-config'

/*
 * Плагин Nitro v3 (`server/plugin.ts`): хук `request` кладёт build-id в заголовки события, хук `response` ставит
 * `Cache-Control` по умолчанию и `Service-Worker-Allowed` готовому ответу. Здесь — проводка хуков; правила политики —
 * cache-policy.test.ts, настоящий сервер и порядок с `routeRules` ручки — e2e (cache-headers.test.ts,
 * handler-headers.test.ts). Nitro заменён заглушкой `nitro`, runtime-конфиг — заглушкой источника конфига `nuxt/server`
 * (vitest.config.ts); хелперы `nuxt/server` (`getRequestURL`, `getRequestHeader`) настоящие, событие — минимум, который
 * они читают: `req`.
 */

const HTML_CACHE = 'no-cache, no-store, must-revalidate'
const GUARD_OPTIONS = {
  buildIdHeader: 'x-app-build-id',
  htmlPaths: ['/**'],
  immutablePaths: ['/_nuxt/**'],
  apiPaths: ['/api/**'],
  serviceWorkerPath: '/service-worker.js',
}

interface SeededEvent {
  res: { headers: Headers; errHeaders?: Headers }
}

type RequestHook = (event: SeededEvent) => void
type ResponseHook = (response: Response, event: { req: Request }) => void

const registered = new Map<string, unknown>()
let onRequest: RequestHook
let onResponse: ResponseHook

beforeAll(() => {
  /* Заглушка definePlugin отдаёт сам setup-колбэк: плагин вызываем как обычную функцию. */
  const setup = plugin as unknown as (nitroApp: { hooks: { hook: (name: string, handler: unknown) => void } }) => void
  setup({
    hooks: {
      hook(name, handler) {
        registered.set(name, handler)
      },
    },
  })
  onRequest = registered.get('request') as RequestHook
  onResponse = registered.get('response') as ResponseHook
})

beforeEach(() => {
  runtimeConfigStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', buildId: 'build-a' }
  runtimeConfigStub.config.public = { staleDeployGuard: { ...GUARD_OPTIONS } }
})

/* Готовый ответ после хука: запрос `path` с заголовком Accept (если задан), у ответа — статус и заголовки. */
function respond(
  path: string,
  options: { accept?: string; headers?: Record<string, string>; status?: number } = {},
): Response {
  const req = new Request(`http://app.example.com${path}`, {
    headers: options.accept === undefined ? {} : { accept: options.accept },
  })
  const status = options.status ?? 200
  /* У 304 тела быть не может: конструктор Response такого не допускает. */
  const response = new Response(status === 304 ? null : 'body', { status, headers: options.headers })
  onResponse(response, { req })
  return response
}

/* Событие хука `request` до ручки: пустые заголовки ответа. */
function seed(withErrHeaders = true): SeededEvent {
  const event: SeededEvent = { res: { headers: new Headers(), errHeaders: withErrHeaders ? new Headers() : undefined } }
  onRequest(event)
  return event
}

describe('server/plugin — плагин регистрирует ровно два хука', () => {
  it('request и response; второй путь живёт в плагине рендерера', () => {
    expect([...registered.keys()].toSorted()).toEqual(['request', 'response'])
  })
})

describe('server/plugin — хук request: x-app-build-id', () => {
  it('buildId из runtime-конфига — в заголовки успешного и ошибочного ответа события', () => {
    const { res } = seed()

    expect(res.headers.get('x-app-build-id')).toBe('build-a')
    expect(res.errHeaders?.get('x-app-build-id')).toBe('build-a')
  })

  it('имя заголовка — опция buildIdHeader; прежнего имени нет', () => {
    runtimeConfigStub.config.public = { staleDeployGuard: { ...GUARD_OPTIONS, buildIdHeader: 'x-foo-build' } }

    const { res } = seed()

    expect(res.headers.get('x-foo-build')).toBe('build-a')
    expect(res.headers.has('x-app-build-id')).toBe(false)
  })

  it.each([
    ['пустой buildId', ''],
    ['buildId — не строка', 42],
    ['buildId не задан', undefined],
  ])('%s → заголовков нет', (_name, buildId) => {
    runtimeConfigStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', buildId }

    const { res } = seed()

    expect([...res.headers]).toEqual([])
    expect([...(res.errHeaders ?? [])]).toEqual([])
  })

  it('у события нет errHeaders (другая версия h3) → build-id только в headers, без ошибки', () => {
    const { res } = seed(false)

    expect(res.headers.get('x-app-build-id')).toBe('build-a')
  })
})

describe('server/plugin — хук response: Cache-Control по умолчанию', () => {
  it.each([
    ['/api/foo', 'no-store'],
    ['/_nuxt/entry.js', 'public, max-age=31536000, immutable'],
    ['/', 'no-cache, must-revalidate'],
    ['/chat/abc', 'no-cache, must-revalidate'],
  ])('%s без своего заголовка → %s', (path, expected) => {
    expect(respond(path).headers.get('cache-control')).toBe(expected)
  })

  it.each(['/api/files/key', '/_nuxt/entry.js', '/metrics', '/service-worker.js'])(
    '%s со своим Cache-Control → ручка главнее модуля',
    (path) => {
      const { headers } = respond(path, { headers: { 'cache-control': 'private, max-age=60' } })

      expect(headers.get('cache-control')).toBe('private, max-age=60')
    },
  )

  it.each([
    ['/api/foo', 404],
    ['/api/foo', 500],
    ['/_nuxt/missing.js', 404],
    ['/', 503],
  ])('ответ с ошибкой (%s, %i) → значение по умолчанию не ставится', (path, status) => {
    expect(respond(path, { status }).headers.has('cache-control')).toBe(false)
  })

  it('ответ с ошибкой и своим заголовком (Nitro/Nuxt) → заголовок не тронут', () => {
    const { headers } = respond('/_nuxt/missing.js', { status: 404, headers: { 'cache-control': 'no-store' } })

    expect(headers.get('cache-control')).toBe('no-store')
  })

  it('304 под /_nuxt — не ошибка: immutable', () => {
    expect(respond('/_nuxt/entry.js', { status: 304 }).headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    )
  })

  it('Accept: text/html → no-store поверх заголовка ручки и при ошибке: навигация браузера', () => {
    expect(respond('/', { accept: 'text/html,application/xhtml+xml' }).headers.get('cache-control')).toBe(HTML_CACHE)
    expect(
      respond('/api/page', { accept: 'text/html', headers: { 'cache-control': 'private, max-age=60' } }).headers.get(
        'cache-control',
      ),
    ).toBe(HTML_CACHE)
    expect(respond('/nope', { accept: 'text/html', status: 404 }).headers.get('cache-control')).toBe(HTML_CACHE)
  })

  it.each([['application/json'], ['*/*'], ['image/avif,image/webp,*/*;q=0.8']])(
    'Accept: %s → политика пути, ручка главнее',
    (accept) => {
      expect(
        respond('/api/f', { accept, headers: { 'cache-control': 'private, max-age=60' } }).headers.get('cache-control'),
      ).toBe('private, max-age=60')
      expect(respond('/api/f', { accept }).headers.get('cache-control')).toBe('no-store')
    },
  )

  it('опции проекта: другие шаблоны — другой вид пути', () => {
    runtimeConfigStub.config.public = {
      staleDeployGuard: { ...GUARD_OPTIONS, apiPaths: ['/api/v2/**'], htmlPaths: ['/**'] },
    }

    expect(respond('/api/v2/foo').headers.get('cache-control')).toBe('no-store')
    expect(respond('/api/v1/foo').headers.get('cache-control')).toBe('no-cache, must-revalidate')
  })

  it('путь вне всех шаблонов → заголовок не ставится', () => {
    runtimeConfigStub.config.public = { staleDeployGuard: { ...GUARD_OPTIONS, htmlPaths: [] } }

    expect(respond('/chat/abc').headers.has('cache-control')).toBe(false)
  })
})

describe('server/plugin — хук response: service worker', () => {
  it('Service-Worker-Allowed при любом статусе, Cache-Control — по умолчанию no-store', () => {
    for (const path of ['/service-worker.js', '/service-worker.js?v=2']) {
      const { headers } = respond(path)

      expect(headers.get('cache-control')).toBe(HTML_CACHE)
      expect(headers.get('service-worker-allowed')).toBe('/')
    }
    expect(respond('/service-worker.js', { status: 404 }).headers.get('service-worker-allowed')).toBe('/')
  })

  it('serviceWorkerPath — опция: действует свой путь, прежний обычный', () => {
    runtimeConfigStub.config.public = { staleDeployGuard: { ...GUARD_OPTIONS, serviceWorkerPath: '/sw.js' } }

    const custom = respond('/sw.js')
    const stock = respond('/service-worker.js')

    expect(custom.headers.get('cache-control')).toBe(HTML_CACHE)
    expect(custom.headers.get('service-worker-allowed')).toBe('/')
    expect(stock.headers.get('cache-control')).toBe('no-cache, must-revalidate')
    expect(stock.headers.has('service-worker-allowed')).toBe(false)
  })

  it('прочие пути не получают Service-Worker-Allowed', () => {
    expect(respond('/_nuxt/entry.js').headers.has('service-worker-allowed')).toBe(false)
  })
})

describe('server/plugin — хук response: неизменяемые заголовки', () => {
  it('Response.redirect() (заголовки неизменяемы) → без исключения, ответ прежний', () => {
    const req = new Request('http://app.example.com/api/redirect')
    const response = Response.redirect('http://example.com/', 302)

    expect(() => {
      onResponse(response, { req })
    }).not.toThrow()
    expect(response.headers.get('location')).toBe('http://example.com/')
    expect(response.headers.has('cache-control')).toBe(false)
  })
})
