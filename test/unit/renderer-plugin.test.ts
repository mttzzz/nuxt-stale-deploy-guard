import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import plugin from '../../src/runtime/server/renderer'
import { runtimeConfigStub } from './stubs/server-runtime-config'

/*
 * Плагин рендерера Nuxt (`server/renderer.ts`): хук `render:document` отдаёт документ с маркером повтора вторым путём —
 * с ассетами с собственного origin (правила переписывания — origin-fallback.test.ts, настоящий сервер — e2e). Здесь —
 * проводка хука: когда он применяется и когда документ остаётся прежним (и даже не сериализуется). Рендерер заменён
 * реестром хуков в памяти, runtime-конфиг — заглушкой источника конфига `nuxt/server` (vitest.config.ts); событие — то,
 * что читает плагин: `event.url`.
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

type RenderDocumentHook = (document: { html: string }, extra: { event: { url: URL } }) => void

const registered = new Map<string, unknown>()
let renderDocument: RenderDocumentHook

beforeAll(() => {
  plugin({
    hooks: {
      hook(name, handler) {
        registered.set(name, handler)
        return () => {
          registered.delete(name)
        }
      },
    },
  })
  const handler = registered.get('render:document')
  if (typeof handler !== 'function') {
    throw new TypeError('плагин не зарегистрировал хук render:document')
  }
  renderDocument = handler as RenderDocumentHook
})

beforeEach(() => {
  runtimeConfigStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: CDN, buildId: 'build-a' }
})

function pageEvent(path: string) {
  return { url: new URL(path, 'http://app.example.com') }
}

/* Документ, как его отдаёт рендерер: `html` сериализуется лениво, при первом чтении; тест считает чтения. */
function lazyDocument(html = DOCUMENT) {
  let current = html
  const document = {
    reads: 0,
    get html() {
      document.reads++
      return current
    },
    set html(value: string) {
      current = value
    },
  }
  return document
}

describe('server/renderer — плагин регистрирует ровно один хук', () => {
  it('render:document и ничего больше', () => {
    expect([...registered.keys()]).toEqual(['render:document'])
  })
})

describe('server/renderer — хук render:document: документ с маркером повтора', () => {
  it.each([
    ['sdg-retry=chunk', '/?sdg-retry=chunk'],
    ['sdg-retry=entry', '/?sdg-retry=entry'],
    ['маркер без значения', '/invite/abc?sdg-retry'],
    ['маркер после прочих параметров', '/a?x=1&sdg-retry=chunk&y=2'],
  ])('%s → ассеты сборки с origin, cdnURL в конфиге клиента пуст, файлы пользователей на месте', (_name, path) => {
    const document = lazyDocument()

    renderDocument(document, { event: pageEvent(path) })

    expect(document.html).toBe(REWRITTEN)
  })

  it('baseURL с путём: ассеты уходят на baseURL + buildAssetsDir', () => {
    runtimeConfigStub.config.app = { baseURL: '/app/', buildAssetsDir: '/_nuxt/', cdnURL: CDN }
    const document = lazyDocument()

    renderDocument(document, { event: pageEvent('/app/?sdg-retry=chunk') })

    expect(document.html).toContain('<script type="module" src="/app/_nuxt/entry.js"></script>')
    expect(document.html).not.toContain(`${CDN}/_nuxt/`)
  })
})

describe('server/renderer — хук render:document: документ не меняется и не сериализуется', () => {
  it.each([
    ['без маркера', '/'],
    ['без маркера, с прочими параметрами', '/?x=1'],
    ['текст маркера — в значении чужого параметра', '/?x=sdg-retry'],
    ['похожий ключ — не маркер', '/?x-sdg-retry=chunk'],
  ])('%s → ни одного чтения html, документ прежний', (_name, path) => {
    const document = lazyDocument()

    renderDocument(document, { event: pageEvent(path) })

    expect(document.reads).toBe(0)
    expect(document.html).toBe(DOCUMENT)
  })

  it.each([
    ['cdnURL пуст', ''],
    ['cdnURL не задан', undefined],
  ])('маркер есть, но %s → документ прежний, чтения html нет', (_name, cdnURL) => {
    runtimeConfigStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL }
    const document = lazyDocument()

    renderDocument(document, { event: pageEvent('/?sdg-retry=chunk') })

    expect(document.reads).toBe(0)
    expect(document.html).toBe(DOCUMENT)
  })

  it('адреса CDN и origin совпадают (cdnURL — тот же корень) → документ прежний', () => {
    runtimeConfigStub.config.app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '/' }
    const document = lazyDocument()

    renderDocument(document, { event: pageEvent('/?sdg-retry=chunk') })

    expect(document.reads).toBe(0)
    expect(document.html).toBe(DOCUMENT)
  })
})
