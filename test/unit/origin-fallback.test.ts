import { describe, expect, it } from 'vitest'

import { isHtmlResponse, resolveOriginRewrite, rewriteHtmlToOrigin } from '../../src/runtime/origin-fallback'

/*
 * Правило второго пути «через origin» (origin-fallback.ts): что и на что переписывается в HTML документа-повтора.
 * Хук Nitro, который его применяет (маркер в запросе, тип ответа, runtime-конфиг), — nitro-plugin.test.ts; настоящий
 * HTML настоящей сборки — e2e (origin-fallback-spa.test.ts, origin-fallback-ssr.test.ts).
 */

const CDN = 'https://cdn.example.com'

describe('resolveOriginRewrite — когда второй путь есть', () => {
  it('cdnURL, baseURL и buildAssetsDir по умолчанию: ассеты с CDN → с корня origin', () => {
    expect(resolveOriginRewrite({ cdnURL: CDN, baseURL: '/', buildAssetsDir: '/_nuxt/' })).toEqual({
      fromPrefix: 'https://cdn.example.com/_nuxt/',
      toPrefix: '/_nuxt/',
      cdnURL: CDN,
    })
  })

  it.each([
    ['cdnURL без значения', { cdnURL: '' }],
    ['cdnURL не задан', {}],
    ['cdnURL — не строка (null)', { cdnURL: null }],
    ['cdnURL — не строка (число)', { cdnURL: 42 }],
  ])('второго пути нет: %s', (_name, app) => {
    expect(resolveOriginRewrite({ baseURL: '/', buildAssetsDir: '/_nuxt/', ...app })).toBeUndefined()
  })

  it('адреса CDN и origin совпадают (cdnURL — тот же корень) — переписывать нечего', () => {
    expect(resolveOriginRewrite({ cdnURL: '/', baseURL: '/', buildAssetsDir: '/_nuxt/' })).toBeUndefined()
  })

  it.each([
    [
      'хвостовой слэш у cdnURL',
      'https://cdn.example.com/',
      '/',
      '/_nuxt/',
      'https://cdn.example.com/_nuxt/',
      '/_nuxt/',
    ],
    [
      'несколько хвостовых слэшей',
      'https://cdn.example.com///',
      '/',
      '/_nuxt/',
      'https://cdn.example.com/_nuxt/',
      '/_nuxt/',
    ],
    [
      'путь у cdnURL',
      'https://cdn.example.com/static',
      '/',
      '/_nuxt/',
      'https://cdn.example.com/static/_nuxt/',
      '/_nuxt/',
    ],
    [
      'путь и слэш у cdnURL',
      'https://cdn.example.com/static/',
      '/',
      '/_nuxt/',
      'https://cdn.example.com/static/_nuxt/',
      '/_nuxt/',
    ],
    ['baseURL с путём', CDN, '/app/', '/_nuxt/', 'https://cdn.example.com/_nuxt/', '/app/_nuxt/'],
    ['baseURL без хвостового слэша', CDN, '/app', '/_nuxt/', 'https://cdn.example.com/_nuxt/', '/app/_nuxt/'],
    ['buildAssetsDir без слэшей', CDN, '/', '_nuxt', 'https://cdn.example.com/_nuxt/', '/_nuxt/'],
    ['buildAssetsDir вложенный', CDN, '/', '/assets/build/', 'https://cdn.example.com/assets/build/', '/assets/build/'],
    ['протокол-относительный cdnURL', '//cdn.example.com', '/', '/_nuxt/', '//cdn.example.com/_nuxt/', '/_nuxt/'],
    ['относительный baseURL', CDN, './', '/_nuxt/', 'https://cdn.example.com/_nuxt/', './_nuxt/'],
  ])('%s', (_name, cdnURL, baseURL, buildAssetsDir, fromPrefix, toPrefix) => {
    expect(resolveOriginRewrite({ cdnURL, baseURL, buildAssetsDir })).toEqual({ fromPrefix, toPrefix, cdnURL })
  })

  it('baseURL и buildAssetsDir не заданы — берутся значения Nuxt по умолчанию (`/` и `/_nuxt/`)', () => {
    expect(resolveOriginRewrite({ cdnURL: CDN })).toEqual({
      fromPrefix: 'https://cdn.example.com/_nuxt/',
      toPrefix: '/_nuxt/',
      cdnURL: CDN,
    })
  })
})

/* Документ в том виде, в каком его собирает рендерер Nuxt 4: import map, стиль, modulepreload, entry, prefetch, конфиг. */
const HEAD = [
  `<script type="importmap">{"imports":{"#entry":"${CDN}/_nuxt/B8LKD0nC.js"}}</script>`,
  `<link rel="stylesheet" href="${CDN}/_nuxt/entry.0N8X_cIM.css" crossorigin>`,
  `<link rel="modulepreload" as="script" crossorigin href="${CDN}/_nuxt/B8LKD0nC.js">`,
  `<script type="module" src="${CDN}/_nuxt/B8LKD0nC.js" crossorigin></script>`,
  `<link rel="prefetch" as="script" crossorigin href="${CDN}/_nuxt/BBVfI6f2.js">`,
].join('')
const CONFIG = `window.__NUXT__={};window.__NUXT__.config={public:{},app:{baseURL:"/",buildId:"abc",buildAssetsDir:"/_nuxt/",cdnURL:"${CDN}"}}`
function html(body = '<div id="__nuxt"></div>') {
  return `<!DOCTYPE html><html><head>${HEAD}</head><body>${body}<script>${CONFIG}</script></body></html>`
}

const RULE = { fromPrefix: `${CDN}/_nuxt/`, toPrefix: '/_nuxt/', cdnURL: CDN }

describe('rewriteHtmlToOrigin — что переписывается', () => {
  it('адреса ассетов сборки во всех тегах: import map, стиль, modulepreload, entry, prefetch', () => {
    const rewritten = rewriteHtmlToOrigin(html(), RULE)

    expect(rewritten).toContain('{"imports":{"#entry":"/_nuxt/B8LKD0nC.js"}}')
    expect(rewritten).toContain('<link rel="stylesheet" href="/_nuxt/entry.0N8X_cIM.css" crossorigin>')
    expect(rewritten).toContain('<link rel="modulepreload" as="script" crossorigin href="/_nuxt/B8LKD0nC.js">')
    expect(rewritten).toContain('<script type="module" src="/_nuxt/B8LKD0nC.js" crossorigin></script>')
    expect(rewritten).toContain('<link rel="prefetch" as="script" crossorigin href="/_nuxt/BBVfI6f2.js">')
    expect(rewritten).not.toContain(`${CDN}/_nuxt/`)
  })

  it('поле cdnURL в конфиге клиента — пустая строка, соседние поля конфига на месте', () => {
    const rewritten = rewriteHtmlToOrigin(html(), RULE)

    expect(rewritten).toContain('app:{baseURL:"/",buildId:"abc",buildAssetsDir:"/_nuxt/",cdnURL:""}')
    expect(rewritten).not.toContain(`cdnURL:"${CDN}"`)
  })

  it('до и после: единственные различия — префикс ассетов и поле cdnURL', () => {
    const before = html()
    const after = rewriteHtmlToOrigin(before, RULE)

    expect(after).toBe(before.replaceAll(`${CDN}/_nuxt/`, '/_nuxt/').replace(`cdnURL:"${CDN}"`, 'cdnURL:""'))
  })

  it('с baseURL-путём адреса уходят в baseURL + buildAssetsDir', () => {
    const rule = resolveOriginRewrite({ cdnURL: CDN, baseURL: '/app/', buildAssetsDir: '/_nuxt/' })

    const rewritten = rewriteHtmlToOrigin(html(), rule!)

    expect(rewritten).toContain('<script type="module" src="/app/_nuxt/B8LKD0nC.js" crossorigin></script>')
    expect(rewritten).not.toContain(`${CDN}/_nuxt/`)
  })

  it('повторный вызов ничего не меняет (результат — уже документ origin)', () => {
    const once = rewriteHtmlToOrigin(html(), RULE)

    expect(rewriteHtmlToOrigin(once, RULE)).toBe(once)
  })
})

describe('rewriteHtmlToOrigin — что НЕ трогается', () => {
  it('другие адреса на тот же хост: файлы пользователей, public-файлы, preconnect на CDN', () => {
    const body = [
      `<img src="${CDN}/uploads/avatar.png">`,
      `<a href="${CDN}/_nuxt-extra/file.js">x</a>`,
      `<link rel="preconnect" href="${CDN}">`,
      `<link rel="icon" href="${CDN}/favicon.ico">`,
    ].join('')
    const rewritten = rewriteHtmlToOrigin(html(body), RULE)

    expect(rewritten).toContain(body)
  })

  it('чужое поле cdnURL: другое значение и чужой ключ с похожим именем остаются', () => {
    const body =
      '<script>var a={cdnURL:"https://other.example.com"};var b={mycdnURL:"https://cdn.example.com"}</script>'
    const rewritten = rewriteHtmlToOrigin(html(body), RULE)

    expect(rewritten).toContain(body)
  })

  it('HTML без адресов CDN возвращается без изменений', () => {
    const plain = '<!DOCTYPE html><html><head></head><body><div id="__nuxt"></div></body></html>'

    expect(rewriteHtmlToOrigin(plain, RULE)).toBe(plain)
  })

  it('точки в адресе — не «любой символ»: похожий хост не задевается', () => {
    const lookalike =
      '<link href="https://cdnXexampleYcom/_nuxt/a.js"><script>var c={cdnURL:"https://cdnXexampleYcom"}</script>'

    expect(rewriteHtmlToOrigin(lookalike, RULE)).toBe(lookalike)
  })

  it('спецпоследовательности замены (`$&`, `$1`) в baseURL вставляются буквально', () => {
    const rule = resolveOriginRewrite({ cdnURL: CDN, baseURL: '/a$&b$1/', buildAssetsDir: '/_nuxt/' })

    const rewritten = rewriteHtmlToOrigin(`<script src="${CDN}/_nuxt/e.js"></script>`, rule!)

    expect(rewritten).toBe('<script src="/a$&b$1/_nuxt/e.js"></script>')
  })
})

describe('isHtmlResponse', () => {
  it.each([
    ['text/html;charset=utf-8', 'content-type'],
    ['text/html', 'content-type'],
    ['TEXT/HTML; charset=UTF-8', 'content-type'],
    ['text/html;charset=utf-8', 'Content-Type'],
  ])('HTML: %s (ключ %s)', (value, key) => {
    expect(isHtmlResponse({ [key]: value, 'x-powered-by': 'Nuxt' })).toBe(true)
  })

  it.each([
    ['JSON', { 'content-type': 'application/json;charset=utf-8' }],
    ['JavaScript (payload)', { 'content-type': 'text/javascript;charset=utf-8' }],
    ['text/htmlx — другой тип', { 'content-type': 'text/htmlx' }],
    ['заголовка нет', { 'x-powered-by': 'Nuxt' }],
    ['значение — массив', { 'content-type': ['text/html'] }],
    ['записи заголовков нет вовсе', undefined],
  ])('не HTML: %s', (_name, headers) => {
    expect(isHtmlResponse(headers)).toBe(false)
  })
})
