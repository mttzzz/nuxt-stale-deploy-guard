import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import plugin from '../../src/runtime/server/plugin'
import { nitroStub } from './stubs/nitropack-runtime'

/*
 * Серверный плагин Nitro (`server/plugin.ts`): хук `render:response` отдаёт документ с маркером повтора вторым путём —
 * с ассетами с собственного origin (правила переписывания — origin-fallback.test.ts, настоящий сервер — e2e). Здесь —
 * проводка хука: когда он применяется и когда ответ остаётся прежним (тот же объект и та же строка). Nitro заменён
 * заглушкой `nitropack/runtime` (vitest.config.ts); событие — минимум, который читает h3 (`getRequestURL`).
 */

const CDN = 'http://cdn.test'
const DOCUMENT = [
  `<!DOCTYPE html><html><head><script type="importmap">{"imports":{"#entry":"${CDN}/_nuxt/entry.js"}}</script>`,
  `<link rel="stylesheet" href="${CDN}/_nuxt/entry.css"><script type="module" src="${CDN}/_nuxt/entry.js"></script></head>`,
  `<body><img src="${CDN}/uploads/a.png"><script>window.__NUXT__={};window.__NUXT__.config={public:{},app:{baseURL:"/",`,
  `buildAssetsDir:"/_nuxt/",cdnURL:"${CDN}"}}</script></body></html>`,
].join('')
const REWRITTEN = [
  `<!DOCTYPE html><html><head><script type="importmap">{"imports":{"#entry":"/_nuxt/entry.js"}}</script>`,
  `<link rel="stylesheet" href="/_nuxt/entry.css"><script type="module" src="/_nuxt/entry.js"></script></head>`,
  `<body><img src="${CDN}/uploads/a.png"><script>window.__NUXT__={};window.__NUXT__.config={public:{},app:{baseURL:"/",`,
  `buildAssetsDir:"/_nuxt/",cdnURL:""}}</script></body></html>`,
].join('')

interface RenderResponse {
  body: unknown
  headers: Record<string, unknown>
}

type RenderResponseHook = (response: RenderResponse, context: { event: unknown }) => void

let renderResponse: RenderResponseHook

beforeAll(() => {
  const hooks = new Map<string, unknown>()
  /* Заглушка defineNitroPlugin отдаёт сам setup-колбэк: плагин вызываем как обычную функцию. */
  const setup = plugin as unknown as (nitroApp: { hooks: { hook: (name: string, handler: unknown) => void } }) => void
  setup({
    hooks: {
      hook(name, handler) {
        hooks.set(name, handler)
      },
    },
  })
  const handler = hooks.get('render:response')
  if (typeof handler !== 'function') {
    throw new TypeError('плагин не зарегистрировал хук render:response')
  }
  renderResponse = handler as RenderResponseHook
})

beforeEach(() => {
  nitroStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: CDN, buildId: 'build-a' }
})

/* Минимум события h3 для `getRequestURL`: заголовок host, путь с query. */
function pageEvent(path: string) {
  return { path, node: { req: { url: path, headers: { host: 'app.example.com' } }, res: {} } }
}

function htmlResponse(body: unknown = DOCUMENT, headers: Record<string, unknown> = {}): RenderResponse {
  return { body, headers: { 'content-type': 'text/html;charset=utf-8', ...headers } }
}

describe('server/plugin — хук render:response: документ с маркером повтора', () => {
  it.each([
    ['sdg-retry=chunk', '/?sdg-retry=chunk'],
    ['sdg-retry=entry', '/?sdg-retry=entry'],
    ['маркер без значения', '/invite/abc?sdg-retry'],
    ['маркер после прочих параметров', '/a?x=1&sdg-retry=chunk&y=2'],
  ])('%s → ассеты сборки с origin, cdnURL в конфиге клиента пуст, файлы пользователей на месте', (_name, path) => {
    const response = htmlResponse()

    renderResponse(response, { event: pageEvent(path) })

    expect(response.body).toBe(REWRITTEN)
  })

  it('заголовок Content-Type заглавными буквами — тоже HTML', () => {
    const response = { body: DOCUMENT, headers: { 'Content-Type': 'text/html; charset=utf-8' } }

    renderResponse(response, { event: pageEvent('/?sdg-retry=chunk') })

    expect(response.body).toBe(REWRITTEN)
  })

  it('baseURL с путём: ассеты уходят на baseURL + buildAssetsDir', () => {
    nitroStub.config.app = { baseURL: '/app/', buildAssetsDir: '/_nuxt/', cdnURL: CDN }
    const response = htmlResponse()

    renderResponse(response, { event: pageEvent('/app/?sdg-retry=chunk') })

    expect(response.body).toContain('<script type="module" src="/app/_nuxt/entry.js"></script>')
    expect(response.body).not.toContain(`${CDN}/_nuxt/`)
  })
})

describe('server/plugin — хук render:response: ответ не меняется', () => {
  it.each([
    ['без маркера', '/'],
    ['без маркера, с прочими параметрами', '/?x=1'],
    ['текст маркера — в значении чужого параметра', '/?x=sdg-retry'],
    ['похожий ключ — не маркер', '/?x-sdg-retry=chunk'],
  ])('%s → тот же объект, та же строка', (_name, path) => {
    const response = htmlResponse()
    const before = { ...response }

    renderResponse(response, { event: pageEvent(path) })

    expect(response).toEqual(before)
    expect(response.body).toBe(DOCUMENT)
  })

  it.each([
    ['cdnURL пуст', ''],
    ['cdnURL не задан', undefined],
  ])('маркер есть, но %s → ответ прежний', (_name, cdnURL) => {
    nitroStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL }
    const response = htmlResponse()

    renderResponse(response, { event: pageEvent('/?sdg-retry=chunk') })

    expect(response.body).toBe(DOCUMENT)
  })

  it.each([
    ['JSON', { 'content-type': 'application/json;charset=utf-8' }],
    ['JavaScript (payload)', { 'content-type': 'text/javascript;charset=utf-8' }],
    ['заголовка нет', {}],
  ])('маркер и cdnURL есть, но ответ — не HTML (%s) → прежний', (_name, headers) => {
    const response: RenderResponse = { body: DOCUMENT, headers }

    renderResponse(response, { event: pageEvent('/?sdg-retry=chunk') })

    expect(response.body).toBe(DOCUMENT)
  })

  it('потоковый SSR (тело — поток, а не строка) → прежний: переписать нечего', () => {
    const stream = new ReadableStream<string>()
    const response = htmlResponse(stream)

    renderResponse(response, { event: pageEvent('/?sdg-retry=chunk') })

    expect(response.body).toBe(stream)
  })

  it('ответ без тела (редирект и т.п.) → прежний, без ошибок', () => {
    const response: RenderResponse = { body: undefined, headers: { 'content-type': 'text/html;charset=utf-8' } }
    const call = vi.fn(() => {
      renderResponse(response, { event: pageEvent('/?sdg-retry=chunk') })
    })

    expect(call).not.toThrow()
    expect(response.body).toBeUndefined()
  })
})
