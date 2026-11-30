import { fileURLToPath } from 'node:url'

import { $fetch, setup } from '@nuxt/test-utils/e2e'
import { describe, expect, it } from 'vitest'

/*
 * Второй путь «через origin» на раскладке kp.modmb.com (fixture `hybrid`: `ssr: true` + `routeRules`, `'/**': ssr: false`,
 * `'/card/**': ssr: true`): SPA-оболочка маршрута с `routeRules.ssr: false` и настоящий SSR-документ идут из одной сборки
 * и через один плагин рендерера. Оболочка здесь — не глобальный `ssr: false` (его проверяет origin-fallback-spa.test.ts),
 * а `ssrContext.noSSR`, который рендерер выставляет сам.
 */
const CDN = 'http://cdn.test'
const CDN_ASSETS = `${CDN}/_nuxt/`

await setup({
  rootDir: fileURLToPath(new URL('../fixtures/hybrid', import.meta.url)),
  env: { NUXT_APP_CDN_URL: CDN },
})

describe.each([
  ['SPA-оболочка (routeRules ssr: false)', '/', false],
  ['SSR-документ (routeRules ssr: true)', '/card/abc', true],
])('%s: маркер sdg-retry при заданном app.cdnURL', (_name, path, isSsr) => {
  it('без маркера — ассеты на CDN, cdnURL в конфиге клиента', async () => {
    const html = await $fetch<string>(path)

    expect(html).toContain(`<script type="module" src="${CDN_ASSETS}`)
    expect(html).toContain(`cdnURL:"${CDN}"`)
  })

  it('с маркером — ассеты с origin, cdnURL в конфиге клиента пуст', async () => {
    const html = await $fetch<string>(`${path}?sdg-retry=chunk`)

    expect(html).not.toContain(CDN_ASSETS)
    expect(html).toMatch(/<script type="module" src="\/_nuxt\/[\w.-]+\.js" crossorigin><\/script>/u)
    expect(html).toContain('cdnURL:""')
    expect(html).not.toContain(`cdnURL:"${CDN}"`)
  })

  it('метка SSR на своём месте: у оболочки её нет, у SSR-документа она сохранена', async () => {
    const html = await $fetch<string>(`${path}?sdg-retry=chunk`)

    expect(/<html\s+data-sdg-ssr=""/u.test(html)).toBe(isSsr)
  })
})
