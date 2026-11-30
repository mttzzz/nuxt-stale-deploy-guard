/*
 * Регекс-паттерны ошибок ЗАГРУЗКИ чанка (async-component / dynamic-import / стиль маршрута), упавшей из-за того,
 * что чанк удалён после деплоя, не дошёл по сети или отдан не тем. Шарятся между chunk-reload guard'ом, Sentry-фильтром
 * (sub-export `/sentry`) и inline-скриптом `dead-load.ts` (его текст собирается из `source` + `flags` этих паттернов).
 *
 * Граница, ради которой список закрытый: ошибка ИСПОЛНЕНИЯ загруженного модуля (TypeError в теле чанка — shiki в
 * Safari 17.5, `.bytes is not a function`, Sentry AI-PUSHKA-BIZ-8Q) под эти паттерны не попадает и guard'ом не
 * обрабатывается: ни `preventDefault`, ни пробы, ни reload, ни автоповтор страницы — настоящая ошибка идёт дальше, в Vue
 * и Sentry. Vite шлёт обе в одно событие `vite:preloadError`, различить их можно только по тексту.
 *
 * `Unable to preload CSS` — сбой `<link rel="stylesheet">` у Vite-хелпера `__vitePreload` («Unable to preload CSS for
 * <url>»): без него CSS-сбой перестал бы считаться сбоем загрузки, когда `vite:preloadError` стал фильтроваться.
 */

export const STALE_CHUNK_PATTERNS: readonly RegExp[] = [
  /Couldn't resolve component/iu,
  /Failed to fetch dynamically imported module/iu,
  /error loading dynamically imported module/iu,
  /Importing a module script failed/iu,
  /Unable to preload CSS/iu,
] as const

export function isStaleChunkMessage(message: string): boolean {
  return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(message))
}

/*
 * Deploy-transient ошибки, которые НЕ являются stale-chunk'ом (не триггерят reload),
 * но шумят в Sentry в окне деплоя. Дропаются только Sentry-фильтром (sub-export `/sentry`),
 * НЕ участвуют в `isStaleChunkError` → `verifyAndReload`.
 *
 * `Error fetching app manifest`: при `experimental.checkOutdatedBuildInterval` Nuxt
 * периодически пингует build-манифест (`/_nuxt/builds/...json`). Во время деплоя
 * (рестарт сервера) или при сетевом блипе `$fetch` падает «TypeError: Failed to fetch»,
 * Nuxt логирует «[nuxt] Error fetching app manifest.» и reject всплывает как
 * onunhandledrejection → Sentry (handled:no). Поллер сам ретраит — это не баг кода,
 * перезагружать страницу на него не нужно.
 */
export const DEPLOY_NOISE_PATTERNS: readonly RegExp[] = [/Error fetching app manifest/iu] as const

export function isDeployNoiseMessage(message: string): boolean {
  return DEPLOY_NOISE_PATTERNS.some((pattern) => pattern.test(message))
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message
  }
  if (typeof err === 'string') {
    return err
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const { message } = err as { message?: unknown }
    if (typeof message === 'string') {
      return message
    }
  }
  return ''
}

export function isStaleChunkError(err: unknown): boolean {
  return isStaleChunkMessage(extractErrorMessage(err))
}
