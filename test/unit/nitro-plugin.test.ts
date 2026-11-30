import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import plugin from '../../src/runtime/server/plugin'
import { runtimeConfigStub } from './stubs/server-runtime-config'

/*
 * Плагин Nitro v3 (`server/plugin.ts`): хук `response` ставит заголовки на готовый ответ — `x-app-build-id` на каждый и
 * no-store на HTML и service worker. Здесь — проводка хука; настоящий сервер и порядок с `routeRules` — e2e
 * (cache-headers.test.ts, custom-paths.test.ts, user-override.test.ts). Nitro заменён заглушкой `nitro`, runtime-конфиг —
 * заглушкой источника конфига `nuxt/server` (vitest.config.ts); хелперы `nuxt/server` (`getRequestURL`,
 * `getRequestHeader`) настоящие, событие — минимум, который они читают: `req`.
 */

const HTML_CACHE = 'no-cache, no-store, must-revalidate'

type ResponseHook = (response: Response, event: { req: Request }) => void

const registered = new Map<string, unknown>()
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
  const handler = registered.get('response')
  if (typeof handler !== 'function') {
    throw new TypeError('плагин не зарегистрировал хук response')
  }
  onResponse = handler as ResponseHook
})

beforeEach(() => {
  runtimeConfigStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', buildId: 'build-a' }
  runtimeConfigStub.config.public = {
    staleDeployGuard: { buildIdHeader: 'x-app-build-id', serviceWorkerPath: '/service-worker.js' },
  }
})

/* Готовый ответ после хука: запрос `path` с заголовком Accept (если задан), у ответа — заголовки `headers`. */
function respond(path: string, options: { accept?: string; headers?: Record<string, string> } = {}): Response {
  const req = new Request(`http://app.example.com${path}`, {
    headers: options.accept === undefined ? {} : { accept: options.accept },
  })
  const response = new Response('body', { headers: options.headers })
  onResponse(response, { req })
  return response
}

describe('server/plugin — плагин регистрирует ровно один хук', () => {
  it('response и ничего больше: второй путь живёт в плагине рендерера', () => {
    expect([...registered.keys()]).toEqual(['response'])
  })
})

describe('server/plugin — x-app-build-id', () => {
  it('buildId из runtime-конфига — в заголовок на любом ответе', () => {
    expect(respond('/api/foo').headers.get('x-app-build-id')).toBe('build-a')
    expect(respond('/_nuxt/entry.js').headers.get('x-app-build-id')).toBe('build-a')
    expect(respond('/', { accept: 'text/html' }).headers.get('x-app-build-id')).toBe('build-a')
  })

  it('имя заголовка — опция buildIdHeader; прежнего имени нет', () => {
    runtimeConfigStub.config.public = {
      staleDeployGuard: { buildIdHeader: 'x-foo-build', serviceWorkerPath: '/service-worker.js' },
    }

    const { headers } = respond('/api/foo')

    expect(headers.get('x-foo-build')).toBe('build-a')
    expect(headers.has('x-app-build-id')).toBe(false)
  })

  it('заголовок обработчика с тем же именем перекрывается значением сборки', () => {
    expect(respond('/api/foo', { headers: { 'x-app-build-id': 'forged' } }).headers.get('x-app-build-id')).toBe(
      'build-a',
    )
  })

  it.each([
    ['пустой buildId', ''],
    ['buildId — не строка', 42],
    ['buildId не задан', undefined],
  ])('%s → заголовка нет', (_name, buildId) => {
    runtimeConfigStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', buildId }

    expect(respond('/api/foo').headers.has('x-app-build-id')).toBe(false)
  })
})

describe('server/plugin — Cache-Control на HTML и service worker', () => {
  it.each([
    ['text/html'],
    ['text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'],
    ['application/json, text/html'],
  ])('Accept: %s → no-store поверх заголовка обработчика', (accept) => {
    const { headers } = respond('/some/page', { accept, headers: { 'cache-control': 'public, max-age=60' } })

    expect(headers.get('cache-control')).toBe(HTML_CACHE)
  })

  it.each([
    ['JSON', 'application/json'],
    ['любой тип', '*/*'],
    ['заголовка Accept нет', undefined],
  ])('Accept: %s, не service worker → Cache-Control обработчика не тронут', (_name, accept) => {
    const { headers } = respond('/api/foo', { accept, headers: { 'cache-control': 'private, max-age=60' } })

    expect(headers.get('cache-control')).toBe('private, max-age=60')
  })

  it('service worker: no-store и Service-Worker-Allowed при любом Accept, query на путь не влияет', () => {
    for (const path of ['/service-worker.js', '/service-worker.js?v=2']) {
      const { headers } = respond(path, { accept: '*/*' })

      expect(headers.get('cache-control')).toBe(HTML_CACHE)
      expect(headers.get('service-worker-allowed')).toBe('/')
    }
  })

  it('serviceWorkerPath — опция: действует свой путь, прежний обычный', () => {
    runtimeConfigStub.config.public = {
      staleDeployGuard: { buildIdHeader: 'x-app-build-id', serviceWorkerPath: '/sw.js' },
    }

    const custom = respond('/sw.js')
    const stock = respond('/service-worker.js')

    expect(custom.headers.get('cache-control')).toBe(HTML_CACHE)
    expect(custom.headers.get('service-worker-allowed')).toBe('/')
    expect(stock.headers.has('cache-control')).toBe(false)
    expect(stock.headers.has('service-worker-allowed')).toBe(false)
  })

  it('прочие ответы без Accept: text/html не получают ни no-store, ни Service-Worker-Allowed', () => {
    const { headers } = respond('/_nuxt/entry.js', { accept: '*/*' })

    expect(headers.has('cache-control')).toBe(false)
    expect(headers.has('service-worker-allowed')).toBe(false)
  })
})
