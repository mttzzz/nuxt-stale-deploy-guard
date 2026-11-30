/** Правило переписывания для одного ответа; строится из runtime-конфига `app` (`resolveOriginRewrite`). */
export interface OriginRewrite {
    /** Адреса ассетов сборки на CDN с хвостовым слэшем: `https://cdn.example.com/_nuxt/`. */
    fromPrefix: string;
    /** Они же на собственном origin с хвостовым слэшем: `/_nuxt/` (или `/app/_nuxt/` при `baseURL: '/app/'`). */
    toPrefix: string;
    /** Значение `app.cdnURL` как оно лежит в runtime-конфиге (и в сериализованном конфиге клиента). */
    cdnURL: string;
}
/** Поля `runtimeConfig.app`, которые читает правило: тип `unknown` — конфиг приходит снаружи, форму проверяем сами. */
export interface AppRuntimeConfig {
    baseURL?: unknown;
    buildAssetsDir?: unknown;
    cdnURL?: unknown;
}
/**
 * Правило из `runtimeConfig.app` или `undefined`, если второго пути нет: `cdnURL` пуст (ассеты и так на origin) либо
 * адреса CDN и origin совпадают.
 */
export declare function resolveOriginRewrite(app: AppRuntimeConfig): OriginRewrite | undefined;
/** HTML документа-повтора: ассеты сборки — с origin, `app.cdnURL` в конфиге клиента — пустой. */
export declare function rewriteHtmlToOrigin(html: string, rule: OriginRewrite): string;
/** `Content-Type` — HTML? Заголовки в `render:response` — запись из Nuxt, ключ обычно строчными, но не гарантированно. */
export declare function isHtmlResponse(headers: Readonly<Record<string, unknown>> | undefined): boolean;
