import { fileURLToPath } from 'node:url'

import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { describe, expect, it } from 'vitest'

/*
 * Второй путь «через origin» на документе, отрендеренном на сервере (fixture `ssr`: `ssr: true`, import map, серверный
 * плагин метки `data-sdg-ssr`). Рендерер здесь собирает приложение на сервере, а не отдаёт оболочку, но хук
 * `render:document` плагина рендерера видит тот же готовый HTML. Адрес CDN — с путём и хвостовым слэшем: так
 * проверяется, что префикс ассетов, который считает модуль, совпадает с тем, что настоящий рендерер Nuxt вписал в
 * HTML (`joinRelativeURL`). SPA-оболочка и браузер — origin-fallback-spa.test.ts.
 */
const CDN = 'http://cdn.test/static/'
const CDN_ASSETS = 'http://cdn.test/static/_nuxt/'

await setup({
  rootDir: fileURLToPath(new URL('../fixtures/ssr', import.meta.url)),
  env: { NUXT_APP_CDN_URL: CDN },
})

describe('SSR-документ: маркер sdg-retry при заданном app.cdnURL', () => {
  it('без маркера — прежний ответ: ассеты на CDN, import map, конфиг клиента', async () => {
    const html = await $fetch<string>('/')

    expect(html).toContain(`<script type="module" src="${CDN_ASSETS}`)
    expect(html).toContain(`{"imports":{"#entry":"${CDN_ASSETS}`)
    expect(html).toContain(`<link rel="modulepreload" as="script" crossorigin href="${CDN_ASSETS}`)
    expect(html).toContain(`cdnURL:"${CDN}"`)
  })

  it('с маркером — ассеты сборки (entry, import map, modulepreload, стили) с origin, cdnURL в конфиге клиента пуст', async () => {
    const html = await $fetch<string>('/?sdg-retry=chunk')

    expect(html).not.toContain(CDN_ASSETS)
    expect(html).toMatch(/<script type="module" src="\/_nuxt\/[\w.-]+\.js" crossorigin><\/script>/u)
    expect(html).toMatch(/\{"imports":\{"#entry":"\/_nuxt\/[\w.-]+\.js"\}\}/u)
    expect(html).toMatch(/<link rel="modulepreload" as="script" crossorigin href="\/_nuxt\/[\w.-]+\.js">/u)
    expect(html).toContain('cdnURL:""')
    expect(html).not.toContain(`cdnURL:"${CDN}"`)
  })

  it('содержимое страницы, payload и метка SSR не тронуты', async () => {
    const plain = await $fetch<string>('/')
    const retry = await $fetch<string>('/?sdg-retry=chunk')

    expect(retry).toContain('data-testid="root"')
    expect(retry).toContain('ssr fixture')
    expect(retry).toMatch(/<html\s+data-sdg-ssr=""/u)
    expect(retry).toContain('id="__NUXT_DATA__"')
    /* Всё, что не адрес ассета сборки и не поле cdnURL, совпадает с обычным ответом; исключение одно — `path` в payload
       (адрес запроса, он несёт маркер, как и URL страницы). */
    expect(retry.split('sdg-retry=chunk')).toHaveLength(2)
    expect(retry.replace('?sdg-retry=chunk', '')).toBe(
      plain.replaceAll(CDN_ASSETS, '/_nuxt/').replace(`cdnURL:"${CDN}"`, 'cdnURL:""'),
    )
  })

  it('заголовки сохранены, переписанный документ приходит целиком', async () => {
    const plain = await fetch('/', { headers: { accept: 'text/html' } })
    const retry = await fetch('/?sdg-retry=chunk', { headers: { accept: 'text/html' } })
    const body = await retry.text()

    expect(retry.headers.get('cache-control')).toBe(plain.headers.get('cache-control'))
    expect(retry.headers.get('content-type')).toBe(plain.headers.get('content-type'))
    /* Nitro v3 отдаёт документ потоком, без Content-Length: полноту тела держит закрывающий тег. Неверный
       Content-Length, будь он, обрезал бы тело или оборвал чтение. */
    expect(body.trimEnd().endsWith('</html>')).toBe(true)
  })
})
