import { fileURLToPath } from 'node:url'

import { $fetch, createPage, fetch, setup, url } from '@nuxt/test-utils/e2e'
import type { Page } from 'playwright-core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  CDN_ORIGIN,
  installFakeCdn,
  readClientCdnURL,
  recordTraffic,
  trackPageEvents,
  type Traffic,
  waitForMounted,
} from './helpers/fake-cdn'

/*
 * Второй путь «через origin» на прод-сборке SPA-фикстуры `origin-fallback` и настоящем Chromium (Sentry
 * AI-PUSHKA-BIZ-8Q, 9P). Ассеты сборки в HTML лежат на «CDN» — вымышленном `http://cdn.test` (рантайм
 * `NUXT_APP_CDN_URL`), который тест обслуживает из `public/` фикстуры и по команде роняет. Документ, доказавший сбой,
 * повторяется с маркером `sdg-retry`, и сервер отдаёт его с ассетами с собственного origin: сначала HTML (без браузера),
 * затем четыре сценария: (i) CDN лежит с первой загрузки, (ii) CDN падает на смонтированной странице, (iii) модуль
 * маршрута бросает ошибку при ИСПОЛНЕНИИ — guard её не трогает, (iv) сбой CSS по-прежнему обрабатывается guard'ом.
 */
await setup({
  rootDir: fileURLToPath(new URL('../fixtures/origin-fallback', import.meta.url)),
  env: { NUXT_APP_CDN_URL: CDN_ORIGIN },
  browser: true,
})

/* Браузер, навигации и пробы guard'а (4 × 400 мс): 5 с по умолчанию мало, когда CI занят соседними сборками. */
vi.setConfig({ testTimeout: 30_000 })

const CDN_ASSETS = `${CDN_ORIGIN}/_nuxt/`
const CDN_CONFIG_FIELD = `cdnURL:"${CDN_ORIGIN}"`

const pages: Page[] = []

afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.context().close()))
})

/* Страница с вымышленным CDN, записью трафика и слушателями событий guard'а и Vite в каждом документе. */
async function openPage() {
  const page = await createPage()
  pages.push(page)
  const cdn = await installFakeCdn(page)
  const traffic = recordTraffic(page)
  const events = await trackPageEvents(page)
  return { page, cdn, traffic, events }
}

/* Вход без ожидания `load`: документ с упавшим entry уходит на повтор сам, и `goto` с `load` оборвала бы навигация. */
async function open(page: Page, path: string) {
  await page.goto(url(path), { waitUntil: 'commit' })
}

function originHost() {
  return new URL(url('/')).host
}

/* Хосты запросов ассетов сборки после запроса документа, на который указывает `isRetry`. */
function assetHostsAfter(traffic: Traffic, isRetry: (documentUrl: string) => boolean) {
  const at = traffic.log.findIndex((entry) => entry.kind === 'document' && isRetry(entry.url))
  expect(at, 'документ-повтор не запрашивался').toBeGreaterThanOrEqual(0)
  return traffic.log
    .slice(at + 1)
    .filter((entry) => entry.kind === 'asset')
    .map((entry) => new URL(entry.url).host)
}

function isRetryDocument(documentUrl: string) {
  return new URL(documentUrl).searchParams.has('sdg-retry')
}

describe('HTML документа: маркер sdg-retry при заданном app.cdnURL', () => {
  it('без маркера — прежний ответ: ассеты на CDN, cdnURL в конфиге клиента', async () => {
    const html = await $fetch<string>('/')

    expect(html).toContain(`<script type="module" src="${CDN_ASSETS}`)
    expect(html).toContain(`<link rel="stylesheet" href="${CDN_ASSETS}entry.`)
    expect(html).toContain(`{"imports":{"#entry":"${CDN_ASSETS}`)
    expect(html).toContain(CDN_CONFIG_FIELD)
  })

  it('с маркером — ассеты сборки с собственного origin, cdnURL в конфиге клиента пуст', async () => {
    const html = await $fetch<string>('/?sdg-retry=chunk')

    expect(html).not.toContain(CDN_ASSETS)
    expect(html).toMatch(/<script type="module" src="\/_nuxt\/[\w.-]+\.js" crossorigin><\/script>/u)
    expect(html).toMatch(/<link rel="stylesheet" href="\/_nuxt\/entry\.[\w.-]+\.css" crossorigin>/u)
    expect(html).toMatch(/\{"imports":\{"#entry":"\/_nuxt\/[\w.-]+\.js"\}\}/u)
    expect(html).toContain('cdnURL:""')
    expect(html).not.toContain(CDN_CONFIG_FIELD)
  })

  it('разница между ответами — только префикс ассетов сборки и поле cdnURL', async () => {
    const plain = await $fetch<string>('/')
    const retry = await $fetch<string>('/?sdg-retry=entry')

    expect(retry).not.toBe(plain)
    expect(retry).toBe(plain.replaceAll(CDN_ASSETS, '/_nuxt/').replace(CDN_CONFIG_FIELD, 'cdnURL:""'))
  })

  it('заголовки ответа сохранены, переписанный документ приходит целиком', async () => {
    const plain = await fetch('/', { headers: { accept: 'text/html' } })
    const retry = await fetch('/?sdg-retry=chunk', { headers: { accept: 'text/html' } })
    const body = await retry.text()

    expect(retry.headers.get('cache-control')).toBe(plain.headers.get('cache-control'))
    expect(retry.headers.get('cache-control')).toMatch(/no-store/u)
    expect(retry.headers.get('content-type')).toBe(plain.headers.get('content-type'))
    expect(retry.headers.get('x-app-build-id')).toBe(plain.headers.get('x-app-build-id'))
    /* Nitro v3 отдаёт документ потоком, без Content-Length: полноту тела держит закрывающий тег. Неверный
       Content-Length, будь он, обрезал бы тело или оборвал чтение. */
    expect(body.trimEnd().endsWith('</html>')).toBe(true)
  })

  it('статический JS-чанк с маркером отдаётся как есть: хук видит только документы рендерера', async () => {
    const html = await $fetch<string>('/')
    const asset = /<script type="module" src="http:\/\/cdn\.test(?<path>\/_nuxt\/[\w.-]+\.js)"/u.exec(html)?.groups
      ?.path
    expect(asset, 'entry не найден в HTML').toBeDefined()

    const plain = await fetch(asset!)
    const withMarker = await fetch(`${asset}?sdg-retry=chunk`)

    expect(await withMarker.text()).toBe(await plain.text())
  })
})

describe('(i) CDN лежит с первой загрузки', () => {
  it('автоповтор с sdg-retry → документ с ассетами с origin → приложение монтируется, маркер убран', async () => {
    const { page, cdn, traffic, events } = await openPage()
    cdn.down()

    await open(page, '/')
    await waitForMounted(page)
    await traffic.settled()

    /* Адрес вернулся к виду без маркера: плагин убрал `sdg-retry` после `app:mounted`. */
    await page.waitForURL(url('/'))
    expect(page.url()).toBe(url('/'))
    /* Автоповтор — ровно один, со вторым путём. */
    const documents = traffic.log.filter((entry) => entry.kind === 'document')
    expect(documents.map((entry) => entry.url)).toEqual([url('/'), `${url('/')}?sdg-retry=entry`])
    /* До повтора entry пытался прийти с CDN и был оборван. */
    expect(cdn.hits.length).toBeGreaterThan(0)
    expect(cdn.hits.every((hit) => hit.outcome === 'aborted')).toBe(true)
    /* Документ-повтор: в HTML нет адресов ассетов CDN, а все файлы сборки пришли с origin. */
    const retry = traffic.documents.find((document) => isRetryDocument(document.url))
    expect(retry?.html).toBeDefined()
    expect(retry?.html).not.toContain(CDN_ASSETS)
    const hosts = assetHostsAfter(traffic, isRetryDocument)
    expect(hosts.length).toBeGreaterThan(0)
    expect(new Set(hosts)).toEqual(new Set([originHost()]))
    /* Клиентский конфиг документа-повтора тоже на origin; экрана «Страница не загрузилась» и событий guard'а нет. */
    expect(await readClientCdnURL(page)).toBe('')
    expect(await page.locator('[data-sdg-dead-load]').count()).toBe(0)
    expect(events.guard).toEqual([])
  })

  it('документ — сам себе второй путь: маршрут, открытый после автоповтора, тоже грузит чанки с origin', async () => {
    const { page, cdn, traffic } = await openPage()
    cdn.down()

    await open(page, '/')
    await waitForMounted(page)
    const before = traffic.log.length
    await page.getByTestId('go-about').click()
    await page.getByTestId('about').waitFor()

    const chunks = traffic.log.slice(before).filter((entry) => entry.kind === 'asset')
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.every((entry) => new URL(entry.url).host === originHost())).toBe(true)
    await page.waitForURL(url('/about'))
  })

  it('F5 после этого — снова с CDN (срок жизни второго пути — один документ, состояния нет)', async () => {
    const { page, cdn, traffic } = await openPage()
    cdn.down()
    await open(page, '/')
    await waitForMounted(page)

    cdn.up()
    await page.reload({ waitUntil: 'commit' })
    await waitForMounted(page)
    await traffic.settled()

    const reloaded = traffic.documents.at(-1)
    expect(reloaded?.url).toBe(url('/'))
    expect(reloaded?.html).toContain(CDN_ASSETS)
    expect(cdn.hits.some((hit) => hit.outcome === 'served')).toBe(true)
  })
})

describe('(ii) документ смонтирован с работающего CDN, затем CDN падает', () => {
  it('переход на маршрут с неподгруженным чанком → reload на цель с sdg-retry=chunk → страница открыта, чанки с origin', async () => {
    const { page, cdn, traffic } = await openPage()
    await open(page, '/')
    await waitForMounted(page)
    expect(cdn.hits.every((hit) => hit.outcome === 'served')).toBe(true)

    cdn.down()
    await page.getByTestId('go-about').click()
    await page.getByTestId('about').waitFor()
    await traffic.settled()

    /* Reload пришёл на цель перехода с маркером; после монтирования маркер убран. */
    await page.waitForURL(url('/about'))
    const reload = traffic.log.find((entry) => entry.kind === 'document' && isRetryDocument(entry.url))
    expect(reload?.url).toBe(`${url('/about')}?sdg-retry=chunk`)
    /* Чанк маршрута пытался прийти с CDN и был оборван — это и есть сбой, ради которого сделан reload. */
    expect(cdn.hits.some((hit) => hit.outcome === 'aborted' && hit.url.startsWith(CDN_ASSETS))).toBe(true)
    /* Документ-повтор целиком на origin. */
    const retry = traffic.documents.find((document) => isRetryDocument(document.url))
    expect(retry?.html).not.toContain(CDN_ASSETS)
    const hosts = assetHostsAfter(traffic, isRetryDocument)
    expect(hosts.length).toBeGreaterThan(0)
    expect(new Set(hosts)).toEqual(new Set([originHost()]))
    expect(await page.locator('[data-sdg-dead-load]').count()).toBe(0)
  })

  it('на втором пути к CDN не обращаются вовсе: после запроса документа-повтора ни одного запроса к cdn.test', async () => {
    const { page, cdn, traffic } = await openPage()
    await open(page, '/')
    await waitForMounted(page)
    cdn.down()

    await page.getByTestId('go-about').click()
    await page.getByTestId('about').waitFor()
    await traffic.settled()

    const aborted = cdn.hits.filter((hit) => hit.outcome === 'aborted')
    const documents = traffic.log.filter((entry) => entry.kind === 'document')
    expect(documents).toHaveLength(2)
    expect(aborted.length).toBeGreaterThan(0)
    /* После reload к CDN не обращались вовсе: число оборванных запросов не выросло после запроса документа-повтора. */
    const retryAt = traffic.log.findIndex((entry) => entry.kind === 'document' && isRetryDocument(entry.url))
    expect(traffic.log.slice(retryAt + 1).filter((entry) => entry.url.startsWith(CDN_ORIGIN))).toEqual([])
  })
})

/* Ошибка исполнения модуля `boom.vue` (фикстура): V8 пишет её так; страница ошибки Nuxt показывает сообщение как есть. */
const EXECUTION_ERROR = "Cannot read properties of undefined (reading 'bytes')"

/*
 * Штатный reload Nuxt (`emitRouteChunkError: 'automatic'`, дефолт) перезагружает вкладку на цель упавшего перехода при
 * ЛЮБОМ `vite:preloadError` — и при ошибке исполнения. Это Nuxt, а не guard: у его reload нет маркера `sdg-retry`.
 * Поэтому сценарии проверяют то, что принадлежит guard'у (событие не погашено, отчётов нет, маркера и экрана нет), а
 * итог — на странице ошибки Nuxt с настоящим текстом ошибки, сколько бы документов ни понадобилось до неё.
 */
describe('(iii) модуль маршрута бросает ошибку при ИСПОЛНЕНИИ', () => {
  it('переход после монтирования: событие не гасится, guard молчит, до Nuxt доходит настоящая ошибка', async () => {
    const { page, traffic, events } = await openPage()
    await open(page, '/')
    await waitForMounted(page)

    await page.getByTestId('go-boom').click()
    await page.getByText(EXECUTION_ERROR).waitFor()
    await traffic.settled()

    expect(events.preloadErrors.length).toBeGreaterThan(0)
    expect(events.preloadErrors.every((error) => error.message === EXECUTION_ERROR)).toBe(true)
    expect(events.preloadErrors.some((error) => error.defaultPrevented)).toBe(false)
    expect(events.guard, 'guard не должен отчитываться «чанк не загрузился, билд актуален»').toEqual([])
    expect(traffic.log.filter((entry) => isRetryDocument(entry.url))).toEqual([])
    expect(await page.locator('[data-sdg-dead-load]').count()).toBe(0)
  })

  it('прямой заход на такой маршрут (до монтирования): inline-скрипт молчит — ни автоповтора, ни экрана «не загрузилась»', async () => {
    const { page, traffic, events } = await openPage()

    await open(page, '/boom')
    await page.getByText(EXECUTION_ERROR).waitFor()
    await traffic.settled()

    expect(events.preloadErrors.length).toBeGreaterThan(0)
    expect(events.preloadErrors.some((error) => error.defaultPrevented)).toBe(false)
    expect(events.guard).toEqual([])
    expect(page.url()).toBe(url('/boom'))
    expect(traffic.log.filter((entry) => isRetryDocument(entry.url))).toEqual([])
    expect(await page.locator('[data-sdg-dead-load]').count()).toBe(0)
  })
})

describe('(iv) сбой CSS-preload по-прежнему обрабатывается guard', () => {
  it('Unable to preload CSS: событие гасится, guard отчитывается not-stale, переход при этом открывается', async () => {
    const { page, cdn, events } = await openPage()
    await open(page, '/')
    await waitForMounted(page)
    cdn.failOnly(/\.css$/u)

    await page.getByTestId('go-styled').click()
    await page.getByTestId('styled').waitFor()
    await expect.poll(() => events.guard.length, { timeout: 10_000 }).toBeGreaterThan(0)

    expect(events.preloadErrors).toHaveLength(1)
    expect(events.preloadErrors[0]?.message).toMatch(/Unable to preload CSS/u)
    expect(events.preloadErrors[0]).toMatchObject({ defaultPrevented: true })
    expect(events.guard).toHaveLength(1)
    expect(events.guard[0]?.reason).toBe('not-stale')
    expect(events.guard[0]?.message).toMatch(/Unable to preload CSS/u)
    expect(page.url()).toBe(url('/styled'))
  })
})
