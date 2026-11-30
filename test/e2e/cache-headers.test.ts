import { fileURLToPath } from 'node:url'

import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { describe, expect, it } from 'vitest'

await setup({
  rootDir: fileURLToPath(new URL('../fixtures/default', import.meta.url)),
})

describe('cache headers — fixture: default', () => {
  it('GET / → no-cache, must-revalidate (HTML защищён от Safari heuristic)', async () => {
    const res = await fetch('/', { redirect: 'manual' })
    const cc = res.headers.get('cache-control') ?? ''
    expect(cc).toMatch(/no-cache|no-store|must-revalidate/u)
  })

  it('GET /_nuxt/<chunk>.js → immutable', async () => {
    const html = await $fetch<string>('/')
    const m = /\/_nuxt\/[\w-]+\.js/u.exec(html)
    expect(m, 'chunk url не найден в HTML').toBeTruthy()
    const res = await fetch(m![0])
    const cc = res.headers.get('cache-control') ?? ''
    expect(cc).toMatch(/immutable|max-age=\d{7,}/u)
  })

  it('GET /api/foo → no-store', async () => {
    const res = await fetch('/api/foo')
    expect(res.headers.get('cache-control') ?? '').toMatch(/no-store/u)
  })

  it('Любой response несёт x-app-build-id', async () => {
    const res = await fetch('/api/foo')
    expect(res.headers.get('x-app-build-id')).toBeTruthy()
  })

  it('HTML (Accept: text/html) → no-store: хук ответа усиливает правило no-cache, must-revalidate', async () => {
    const res = await fetch('/', { headers: { accept: 'text/html' } })
    expect(res.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate')
  })

  it('service worker → no-store и Service-Worker-Allowed', async () => {
    const res = await fetch('/service-worker.js')
    expect(res.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate')
    expect(res.headers.get('service-worker-allowed')).toBe('/')
  })

  it('статический чанк тоже несёт x-app-build-id', async () => {
    const html = await $fetch<string>('/')
    const chunk = /\/_nuxt\/[\w-]+\.js/u.exec(html)
    expect(chunk, 'chunk url не найден в HTML').toBeTruthy()
    const res = await fetch(chunk![0])
    expect(res.headers.get('x-app-build-id')).toBeTruthy()
  })

  it('ответ-ошибка (createError) несёт x-app-build-id: заголовки ошибки у h3 свои', async () => {
    const res = await fetch('/api/boom')
    expect(res.status).toBe(418)
    expect(res.headers.get('x-app-build-id')).toBeTruthy()
  })

  it('ответ с неизменяемыми заголовками (Response.redirect, как и fetch() из обработчика) несёт x-app-build-id', async () => {
    const res = await fetch('/api/redirect', { redirect: 'manual' })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('http://example.com/')
    expect(res.headers.get('x-app-build-id')).toBeTruthy()
  })
})
