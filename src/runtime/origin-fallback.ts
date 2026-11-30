/*
 * Второй путь — документ, переживший сбой CDN (Sentry AI-PUSHKA-BIZ-8Q, 9P). Чистые правила переписывания HTML для
 * серверного плагина (`server/plugin.ts`): без Nitro, h3 и рантайма Nuxt, чтобы проверять их без сервера.
 *
 * Зачем. Приложение отдаёт ассеты сборки (`/_nuxt/`) с CDN (runtime `app.cdnURL`), а HTML и API — со своего origin.
 * У части клиентов путь до CDN не работает (корпоративный прокси, оператор), а до origin работает: 25.11.2026 клиента
 * 11 минут не пускало в приложение, и каждая попытка восстановления (автоповтор страницы, «Обновить», reload упавшего
 * перехода) получала тот же HTML с теми же адресами на CDN. Повтор должен идти ДРУГИМ путём.
 *
 * Что делает. На запрос HTML-документа с маркером повтора `sdg-retry` в query (`retry-marker.ts`), при непустом
 * `app.cdnURL`, сервер переписывает в ответе только две вещи:
 *   1) адреса ассетов сборки `${cdnURL}${buildAssetsDir}` → `${baseURL}${buildAssetsDir}`: `<link rel=stylesheet>`,
 *      `modulepreload`/`prefetch`, entry `<script type="module" src>` и import map `#entry`. Дальше документ целиком
 *      живёт на origin: чанки маршрутов Vite резолвит ОТНОСИТЕЛЬНО entry (`import.meta.url`), CSS — относительно
 *      вызывающего модуля;
 *   2) поле `cdnURL` в сериализованном конфиге клиента (`window.__NUXT__.config.app`) → пустая строка: клиентский
 *      `buildAssetsURL()`/`publicAssetsURL()` (манифест сборки, `__publicAssetsURL`) тоже уходит на origin.
 * Остальные адреса на тот же хост (файлы пользователей, public-файлы, `preconnect` на CDN) не трогаются. Без маркера,
 * без `cdnURL` или при совпадении адресов ответ остаётся прежним байт в байт (правило `undefined`).
 *
 * Почему правка текста, а не конфиг запроса. Рендерер Nuxt 4 берёт адреса из общего runtime-конфига (`buildAssetsURL()`
 * читает `useRuntimeConfig().app.cdnURL` без привязки к запросу) и КЕШИРУЕТ адрес entry для import map на весь процесс
 * (`entryImportMapPath`, WeakMap), а SPA-оболочка вообще собирается без запуска приложения — плагинам Nuxt её не
 * подменить. Штатного `cdnURL` на запрос нет, остаётся текст готового HTML.
 *
 * Срок жизни — один документ: ни cookie, ни состояния на сервере. После `app:mounted` клиентский плагин убирает маркер
 * из адреса, но уже загруженный документ остаётся на origin до выгрузки; F5 и новая вкладка снова начинают с CDN.
 */

/** Правило переписывания для одного ответа; строится из runtime-конфига `app` (`resolveOriginRewrite`). */
export interface OriginRewrite {
  /** Адреса ассетов сборки на CDN с хвостовым слэшем: `https://cdn.example.com/_nuxt/`. */
  fromPrefix: string
  /** Они же на собственном origin с хвостовым слэшем: `/_nuxt/` (или `/app/_nuxt/` при `baseURL: '/app/'`). */
  toPrefix: string
  /** Значение `app.cdnURL` как оно лежит в runtime-конфиге (и в сериализованном конфиге клиента). */
  cdnURL: string
}

/** Поля `runtimeConfig.app`, которые читает правило: тип `unknown` — конфиг приходит снаружи, форму проверяем сами. */
export interface AppRuntimeConfig {
  baseURL?: unknown
  buildAssetsDir?: unknown
  cdnURL?: unknown
}

const DEFAULT_BUILD_ASSETS_DIR = '/_nuxt/'

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

/* `${base}${dir}/` с одним слэшем на стыках — как `joinRelativeURL(base, dir, file)` у Nuxt без имени файла. */
function assetsPrefix(base: string, buildAssetsDir: string): string {
  const root = base.replace(/\/+$/u, '')
  const dir = buildAssetsDir.replaceAll(/^\/+|\/+$/gu, '')
  return dir ? `${root}/${dir}/` : `${root}/`
}

/**
 * Правило из `runtimeConfig.app` или `undefined`, если второго пути нет: `cdnURL` пуст (ассеты и так на origin) либо
 * адреса CDN и origin совпадают.
 */
export function resolveOriginRewrite(app: AppRuntimeConfig): OriginRewrite | undefined {
  const cdnURL = stringOr(app.cdnURL, '')
  if (!cdnURL) {
    return undefined
  }
  const buildAssetsDir = stringOr(app.buildAssetsDir, DEFAULT_BUILD_ASSETS_DIR)
  const fromPrefix = assetsPrefix(cdnURL, buildAssetsDir)
  const toPrefix = assetsPrefix(stringOr(app.baseURL, '/'), buildAssetsDir)
  if (fromPrefix === toPrefix) {
    return undefined
  }
  return { fromPrefix, toPrefix, cdnURL }
}

/**
 * Поле `cdnURL` в сериализованном конфиге клиента: `cdnURL:"https://cdn.example.com"` (devalue пишет ключи без
 * кавычек, строки — в двойных). Совпадение ищется по значению из runtime-конфига, чужие `cdnURL:` не задеваются.
 */
function cdnConfigField(cdnURL: string): RegExp {
  const literal = JSON.stringify(cdnURL)
    .slice(1, -1)
    .replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)
  return new RegExp(`(\\bcdnURL:)"${literal}"`, 'gu')
}

/** HTML документа-повтора: ассеты сборки — с origin, `app.cdnURL` в конфиге клиента — пустой. */
export function rewriteHtmlToOrigin(html: string, rule: OriginRewrite): string {
  return html
    .replaceAll(rule.fromPrefix, () => rule.toPrefix)
    .replaceAll(cdnConfigField(rule.cdnURL), (_match, key: string) => `${key}""`)
}

/** `Content-Type` — HTML? Заголовки в `render:response` — запись из Nuxt, ключ обычно строчными, но не гарантированно. */
export function isHtmlResponse(headers: Readonly<Record<string, unknown>> | undefined): boolean {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === 'content-type') {
      return typeof value === 'string' && /^text\/html\b/iu.test(value)
    }
  }
  return false
}
