import { fileURLToPath } from 'node:url'

import { createPage, setup, url } from '@nuxt/test-utils/e2e'
import type { Page, Route } from 'playwright-core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { recordTraffic, type Traffic, waitForMounted } from './helpers/fake-cdn'

/*
 * Остановленная загрузка в настоящем Chromium (Sentry KP-MODMB-COM-1N, Edge 158): прод-сборка SPA-фикстуры `default`.
 * Загрузку документа обрывает `window.stop()` после того, как entry и modulepreload уже пришли, но парсер ещё не дошёл до
 * конца разметки (его держит синхронный скрипт, который тест вставляет в начало `<body>` и не отдаёт): `readyState`
 * становится `complete`, `DOMContentLoaded` не приходит, entry не исполняется — ровно отпечаток инцидента. Видимость
 * вкладки эмулирует init-скрипт (Playwright не прячет вкладки): документ без маркера `sdg-retry` стартует со
 * значения теста, документ-повтор — видимым.
 */
await setup({
  rootDir: fileURLToPath(new URL('../fixtures/default', import.meta.url)),
  browser: true,
})

/* Сборка браузера и две навигации: 5 с по умолчанию мало, когда CI занят соседними сборками. */
vi.setConfig({ testTimeout: 30_000 })

const BLOCKER_PATH = '/__sdg-test-parser-blocker.js'
const STOPPED = { readyState: 'complete', domContentLoaded: false, vueMounted: false }

interface TestWindow {
  sdgTestSetVisibility?: (state: 'hidden' | 'visible') => void
  sdgTestDomContentLoaded?: boolean
}

const pages: Page[] = []

afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.context().close()))
})

/* Вкладка с эмуляцией видимости, записью трафика и «застрявшим» парсером первого документа. */
async function openStoppable(start: 'hidden' | 'visible') {
  const page = await createPage()
  pages.push(page)
  const traffic = recordTraffic(page)
  await page.addInitScript((initial) => {
    let state = new URLSearchParams(location.search).has('sdg-retry') ? 'visible' : initial
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => state === 'hidden' })
    const host = globalThis as unknown as TestWindow
    host.sdgTestSetVisibility = (next) => {
      state = next
      document.dispatchEvent(new Event('visibilitychange'))
    }
    document.addEventListener('DOMContentLoaded', () => {
      host.sdgTestDomContentLoaded = true
    })
  }, start)
  /* Первый документ: синхронный скрипт в начале <body>, ответа на который нет, — парсер стоит, а entry и
     modulepreload из <head> грузятся (их находит сканер предзагрузки). Документ-повтор (с query) сюда не попадает. */
  await page.route(url('/'), async (route) => {
    const response = await route.fetch()
    const html = await response.text()
    await route.fulfill({
      response,
      body: html.replace(/<body(?<attrs>[^>]*)>/u, `<body$<attrs>><script src="${BLOCKER_PATH}"></script>`),
    })
  })
  let blocker: Route | undefined
  await page.route(`**${BLOCKER_PATH}`, (route) => {
    blocker = route
  })
  /* Открыть, дождаться entry и modulepreload (у каждого есть запись Resource Timing, документ ещё разбирается) и
     остановить загрузку, как кнопка «Стоп». */
  async function openAndStop() {
    await page.goto(url('/'), { waitUntil: 'commit' })
    await page.waitForFunction(() => {
      const nodes = [...document.querySelectorAll('script[type="module"][src], link[rel="modulepreload"][href]')]
      return (
        document.readyState === 'loading' &&
        nodes.length > 0 &&
        nodes.every((node) => {
          const address = node instanceof HTMLScriptElement ? node.src : (node as HTMLLinkElement).href
          return performance.getEntriesByName(address).length > 0
        })
      )
    })
    await page.evaluate(() => {
      globalThis.stop()
    })
    try {
      await blocker?.abort()
    } catch {
      /* Запрос к блокеру уже закрыла сама остановка. */
    }
  }
  return { page, traffic, openAndStop }
}

/* Отпечаток остановленной загрузки, как в отчёте KP-MODMB-COM-1N. */
async function readLoadState(page: Page) {
  return page.evaluate(() => ({
    readyState: document.readyState,
    domContentLoaded: (globalThis as unknown as TestWindow).sdgTestDomContentLoaded === true,
    vueMounted: document.querySelector('[data-v-app]') !== null,
  }))
}

function documentUrls(traffic: Traffic) {
  return traffic.log.filter((entry) => entry.kind === 'document').map((entry) => entry.url)
}

describe('остановленная загрузка: entry пришёл, но не исполнился', () => {
  it('фоновая вкладка: пока скрыта — тишина; стала видимой → один повтор с sdg-retry=stopped, приложение смонтировано', async () => {
    const { page, traffic, openAndStop } = await openStoppable('hidden')
    await openAndStop()

    expect(await readLoadState(page)).toEqual(STOPPED)
    await page.waitForTimeout(1500)
    expect(documentUrls(traffic)).toEqual([url('/')])

    await page.evaluate(() => (globalThis as unknown as TestWindow).sdgTestSetVisibility?.('visible'))
    await waitForMounted(page)
    await page.waitForURL(url('/'))

    expect(documentUrls(traffic)).toEqual([url('/'), `${url('/')}?sdg-retry=stopped`])
    expect(await page.locator('[data-sdg-dead-load]').count()).toBe(0)
  })

  it('видимая вкладка: «Стоп» мог нажать человек — сразу не повторяем; ушёл и вернулся → повтор', async () => {
    const { page, traffic, openAndStop } = await openStoppable('visible')
    await openAndStop()

    await page.waitForTimeout(1500)
    expect(documentUrls(traffic)).toEqual([url('/')])
    expect(await readLoadState(page)).toEqual(STOPPED)

    await page.evaluate(() => {
      const host = globalThis as unknown as TestWindow
      host.sdgTestSetVisibility?.('hidden')
      host.sdgTestSetVisibility?.('visible')
    })
    await waitForMounted(page)
    await page.waitForURL(url('/'))

    expect(documentUrls(traffic)).toEqual([url('/'), `${url('/')}?sdg-retry=stopped`])
  })
})
