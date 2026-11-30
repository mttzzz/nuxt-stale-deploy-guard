import { fileURLToPath } from 'node:url'

import { fetch, setup } from '@nuxt/test-utils/e2e'
import { describe, expect, it } from 'vitest'

/*
 * Второй путь «через origin» без `app.cdnURL` (fixture `default`, адрес CDN не задан — ассеты и так на origin): маркер
 * `sdg-retry` в запросе ничего не меняет, ответ тот же байт в байт. Включённый второй путь — origin-fallback-spa.test.ts
 * и origin-fallback-ssr.test.ts.
 */
await setup({
  rootDir: fileURLToPath(new URL('../fixtures/default', import.meta.url)),
})

async function bytesOf(path: string): Promise<Buffer> {
  const response = await fetch(path, { headers: { accept: 'text/html' } })
  return Buffer.from(await response.arrayBuffer())
}

describe('второй путь без app.cdnURL: маркер sdg-retry ничего не меняет', () => {
  it.each(['?sdg-retry=chunk', '?sdg-retry=entry', '?sdg-retry', '?x=1&sdg-retry=chunk'])(
    'GET /%s → тело документа то же, что и без маркера, байт в байт',
    async (query) => {
      const plain = await bytesOf('/')
      const retry = await bytesOf(`/${query}`)

      expect(plain.length).toBeGreaterThan(0)
      expect(retry.equals(plain)).toBe(true)
    },
  )
})
