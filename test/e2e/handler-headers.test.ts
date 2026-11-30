import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'

import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { afterAll, describe, expect, it } from 'vitest'

/*
 * Cache-Control и build-id на настоящей сборке Nitro v3 (fixture `headers`). Правило `headers` в `routeRules` Nitro v3
 * применяет ПОСЛЕ ручки и оно перекрывает заголовок ответа, поэтому политика модуля (cache-policy.ts) — значение по
 * умолчанию, которое ставит хук `response`, только если у ответа своего `Cache-Control` ещё нет. Здесь: ручки со своим
 * заголовком его сохраняют (через event.res.headers, своей Response и ответом чужого сервера с неизменяемыми
 * заголовками), ручки без него получают политику, ассеты, документ, service worker и ошибки — свои значения.
 * Чужой сервер — `node:http` в самом тесте: адрес приходит ручкам через UPSTREAM_PORT.
 */
const PRIVATE = 'private, max-age=60'
const HTML = 'no-cache, no-store, must-revalidate'

const upstream = createServer((request, response) => {
  const own = request.url === '/own' ? { 'cache-control': PRIVATE } : {}
  response.writeHead(200, { 'content-type': 'application/json', ...own })
  response.end('{"ok":true}')
})
upstream.listen(0, '127.0.0.1')
await once(upstream, 'listening')

await setup({
  rootDir: fileURLToPath(new URL('../fixtures/headers', import.meta.url)),
  env: { UPSTREAM_PORT: String((upstream.address() as AddressInfo).port) },
})

afterAll(async () => {
  upstream.closeAllConnections()
  upstream.close()
  await once(upstream, 'close')
})

async function headersOf(path: string, init: RequestInit = {}) {
  const response = await fetch(path, { redirect: 'manual', ...init })
  return { status: response.status, headers: response.headers }
}

describe('ручка под /api со своим Cache-Control: он главнее политики модуля', () => {
  it('поставила через event.res.headers → сохранён', async () => {
    const { status, headers } = await headersOf('/api/own-event')

    expect(status).toBe(200)
    expect(headers.get('cache-control')).toBe(PRIVATE)
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })

  it('вернула Response со своим заголовком → сохранён', async () => {
    const { headers } = await headersOf('/api/own-response')

    expect(headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })

  it('вернула ответ чужого сервера (fetch, заголовки неизменяемы) → заголовок сервера сохранён, build-id на месте', async () => {
    const { status, headers } = await headersOf('/api/proxied-own')

    expect(status).toBe(200)
    expect(headers.get('cache-control')).toBe(PRIVATE)
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })
})

describe('ручка под /api без своего Cache-Control: политика модуля', () => {
  it('обычный ответ → no-store', async () => {
    const { headers } = await headersOf('/api/plain')

    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })

  it('ответ чужого сервера без заголовка (fetch, неизменяемые заголовки) → no-store и build-id', async () => {
    const { status, headers } = await headersOf('/api/proxied-plain')

    expect(status).toBe(200)
    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })

  it('Response.redirect (неизменяемые заголовки) → 302, location, no-store и build-id', async () => {
    const { status, headers } = await headersOf('/api/redirect')

    expect(status).toBe(302)
    expect(headers.get('location')).toBe('http://example.com/')
    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })
})

describe('ассеты сборки', () => {
  it('существующий /_nuxt-ассет → immutable', async () => {
    const html = await $fetch<string>('/')
    const chunk = /\/_nuxt\/[\w-]+\.js/u.exec(html)
    expect(chunk, 'chunk url не найден в HTML').toBeTruthy()

    const { status, headers } = await headersOf(chunk![0])

    expect(status).toBe(200)
    expect(headers.get('cache-control')).toMatch(/immutable/u)
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })

  it('отсутствующий /_nuxt/x.js → 404 с no-store, а не immutable: отсутствие файла не закрепляется в кеше', async () => {
    const { status, headers } = await headersOf('/_nuxt/x.js')

    expect(status).toBe(404)
    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('x-app-build-id')).toBeTruthy()
  })
})

describe('документ и service worker', () => {
  it('SPA-документ → политика HTML: no-cache, must-revalidate; навигация браузера (Accept: text/html) → no-store', async () => {
    const plain = await headersOf('/')
    const navigation = await headersOf('/', { headers: { accept: 'text/html,application/xhtml+xml' } })

    expect(plain.headers.get('cache-control')).toBe('no-cache, must-revalidate')
    expect(navigation.headers.get('cache-control')).toBe(HTML)
    expect(plain.headers.get('x-app-build-id')).toBeTruthy()
    expect(navigation.headers.get('x-app-build-id')).toBe(plain.headers.get('x-app-build-id'))
  })

  it('service worker → no-store и Service-Worker-Allowed', async () => {
    const { headers } = await headersOf('/service-worker.js')

    expect(headers.get('cache-control')).toBe(HTML)
    expect(headers.get('service-worker-allowed')).toBe('/')
  })
})

describe('ошибка ручки', () => {
  it('createError → статус сохранён, build-id на месте, политика по умолчанию (no-store) не ставится', async () => {
    const { status, headers } = await headersOf('/api/boom')

    expect(status).toBe(418)
    expect(headers.get('x-app-build-id')).toBeTruthy()
    expect(headers.get('cache-control')).not.toBe('no-store')
  })
})
