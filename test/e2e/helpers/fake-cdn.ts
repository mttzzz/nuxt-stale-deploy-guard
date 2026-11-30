import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'

import { useTestContext } from '@nuxt/test-utils/e2e'
import type { Page, Response } from 'playwright-core'

/*
 * Оснастка браузерных e2e второго пути «через origin» (origin-fallback-spa.test.ts): настоящий Chromium (Playwright)
 * открывает страницу прод-сборки фикстуры, а «CDN» — вымышленный хост `http://cdn.test`, который тест обслуживает сам:
 * файлы берёт из `public/` собранной фикстуры (то, что в проде лежит в бакете CDN) и по команде «роняет» (`route.abort`:
 * соединение отказано, как у клиента, до которого путь к CDN не доходит). Адрес CDN в HTML задаёт рантайм
 * (`NUXT_APP_CDN_URL`, его выставляет `setup`), сборка обычная.
 */

export const CDN_ORIGIN = 'http://cdn.test'

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

/** Что произошло с запросом к CDN: отдан из `public/`, оборван или файла нет (404). */
export interface CdnHit {
  url: string
  outcome: 'served' | 'aborted' | 'missing'
}

export interface FakeCdn {
  /** Запросы к CDN по порядку. */
  hits: CdnHit[]
  /** CDN «лёг»: все следующие запросы рвутся. */
  down: () => void
  /** CDN снова отвечает. */
  up: () => void
  /** Рвутся только запросы, чей путь подходит под `pattern` (остальные обслуживаются); `undefined` — снять. */
  failOnly: (pattern: RegExp | undefined) => void
}

function publicDir(): string {
  const { nuxt } = useTestContext()
  const output = nuxt?.options.nitro.output?.dir
  if (!output) {
    throw new Error('в контексте e2e нет собранной фикстуры (nuxt.options.nitro.output.dir)')
  }
  return join(output, 'public')
}

/* Файл из `public/` по пути запроса; `null` — файла нет или путь выходит за каталог. */
async function readPublicFile(root: string, pathname: string): Promise<Buffer | null> {
  const file = normalize(join(root, decodeURIComponent(pathname)))
  if (!file.startsWith(root)) {
    return null
  }
  try {
    return await readFile(file)
  } catch {
    return null
  }
}

/** Вешает вымышленный CDN на страницу: до первого запроса, иначе он уйдёт в сеть. */
export async function installFakeCdn(page: Page): Promise<FakeCdn> {
  const root = publicDir()
  const hits: CdnHit[] = []
  let isDown = false
  let failOnly: RegExp | undefined
  await page.route(`${CDN_ORIGIN}/**`, async (route) => {
    const { href, pathname } = new URL(route.request().url())
    if (isDown || failOnly?.test(pathname)) {
      hits.push({ url: href, outcome: 'aborted' })
      await route.abort('connectionrefused')
      return
    }
    const body = await readPublicFile(root, pathname)
    if (body === null) {
      hits.push({ url: href, outcome: 'missing' })
      await route.fulfill({ status: 404, body: 'not found', headers: { 'access-control-allow-origin': '*' } })
      return
    }
    hits.push({ url: href, outcome: 'served' })
    await route.fulfill({
      status: 200,
      body,
      headers: {
        'content-type': MIME[extname(pathname)] ?? 'application/octet-stream',
        /* Entry и чанки грузятся с `crossorigin`: без CORS-заголовка браузер откажет в модуле с чужого хоста. */
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    })
  })
  return {
    hits,
    down() {
      isDown = true
    },
    up() {
      isDown = false
    },
    failOnly(pattern) {
      failOnly = pattern
    },
  }
}

/** Запрос страницы: документ (навигация) или файл сборки под `/_nuxt/` — с любого хоста. */
export interface TrafficEntry {
  kind: 'document' | 'asset'
  url: string
}

export interface Traffic {
  /** Запросы по порядку. */
  log: TrafficEntry[]
  /** Тела ответов на навигацию: HTML каждого документа, который получила страница. */
  documents: { url: string; html: string }[]
  /** Дождаться чтения тел ответов. */
  settled: () => Promise<void>
}

export function recordTraffic(page: Page): Traffic {
  const log: TrafficEntry[] = []
  const documents: Traffic['documents'] = []
  const reads: Promise<void>[] = []
  page.on('request', (request) => {
    if (request.isNavigationRequest()) {
      log.push({ kind: 'document', url: request.url() })
    } else if (new URL(request.url()).pathname.startsWith('/_nuxt/')) {
      log.push({ kind: 'asset', url: request.url() })
    }
  })
  async function readDocument(response: Response) {
    try {
      documents.push({ url: response.url(), html: await response.text() })
    } catch {
      /* Тела нет (редирект, оборванная навигация) — такой документ в журнал не попадает. */
    }
  }
  page.on('response', (response) => {
    if (response.request().isNavigationRequest()) {
      reads.push(readDocument(response))
    }
  })
  return {
    log,
    documents,
    async settled() {
      await Promise.all(reads)
    },
  }
}

/** События, которые страница сообщила тесту за ВСЮ жизнь вкладки (запись переживает навигации); массивы живые. */
export interface PageEvents {
  /** `app:chunk-reload-blocked`: адрес документа, причина и сообщение исходной ошибки. */
  guard: { url: string; reason: string; message: string }[]
  /** `vite:preloadError`: адрес документа, сообщение payload и итог `defaultPrevented` ПОСЛЕ всех слушателей. */
  preloadErrors: { url: string; message: string; defaultPrevented: boolean }[]
}

type PageReport =
  | { kind: 'guard'; url: string; reason: string; message: string }
  | { kind: 'preload'; url: string; message: string; defaultPrevented: boolean }

/* Окно страницы: функция-мост к тесту (`exposeFunction`) и приложение Nuxt (`window.useNuxtApp` кладёт сам Nuxt). */
interface PageWindow {
  sdgReport?: (report: PageReport) => Promise<void>
  useNuxtApp?: () => { isHydrating: boolean; $config: { app: { cdnURL: string } } }
}

/**
 * Слушатели событий guard'а и Vite в каждом документе страницы — раньше любого скрипта приложения. События уходят в Node
 * через `exposeFunction` сразу, поэтому запись не теряется, когда документ уходит на перезагрузку.
 */
export async function trackPageEvents(page: Page): Promise<PageEvents> {
  const events: PageEvents = { guard: [], preloadErrors: [] }
  await page.exposeFunction('sdgReport', (report: PageReport) => {
    if (report.kind === 'guard') {
      events.guard.push({ url: report.url, reason: report.reason, message: report.message })
    } else {
      events.preloadErrors.push({
        url: report.url,
        message: report.message,
        defaultPrevented: report.defaultPrevented,
      })
    }
  })
  /* Тело исполняется В СТРАНИЦЕ (Playwright сериализует функцию): снаружи ничего не видно, поэтому всё — внутри. */
  await page.addInitScript(() => {
    const host = globalThis as unknown as PageWindow & EventTarget
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- функция уходит в страницу вместе с телом скрипта
    function messageOf(value: unknown): string {
      return typeof value === 'string' ? value : ((value as { message?: string } | undefined)?.message ?? String(value))
    }
    host.addEventListener('app:chunk-reload-blocked', (event) => {
      const { detail } = event as CustomEvent<{ reason: string; error?: unknown }>
      void host.sdgReport?.({
        kind: 'guard',
        url: location.href,
        reason: detail.reason,
        message: messageOf(detail.error),
      })
    })
    host.addEventListener('vite:preloadError', (event) => {
      const message = messageOf((event as Event & { payload?: unknown }).payload)
      /* Слушатель стоит первым: итог `defaultPrevented` известен, когда отработали все остальные. */
      setTimeout(() => {
        void host.sdgReport?.({
          kind: 'preload',
          url: location.href,
          message,
          defaultPrevented: event.defaultPrevented,
        })
      }, 0)
    })
  })
  return events
}

/** Приложение смонтировано (Nuxt гидратировался) и главная страница фикстуры на экране. */
export async function waitForMounted(page: Page): Promise<void> {
  await page.waitForFunction(() => (globalThis as unknown as PageWindow).useNuxtApp?.().isHydrating === false)
  await page.getByTestId('root').waitFor()
}

/** `runtimeConfig.app.cdnURL` в клиентском конфиге текущего документа. */
export function readClientCdnURL(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (globalThis as unknown as PageWindow).useNuxtApp?.().$config.app.cdnURL)
}
