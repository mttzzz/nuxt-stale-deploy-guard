export type CacheKind = 'html' | 'immutable' | 'api' | 'serviceWorker';
/** Шаблоны путей из опций модуля. */
export interface CachePaths {
    htmlPaths: readonly string[];
    immutablePaths: readonly string[];
    apiPaths: readonly string[];
    serviceWorkerPath: string;
}
/** Вид пути по шаблонам опций или `undefined`, если путь не подходит ни под один. */
export type CachePolicy = (pathname: string) => CacheKind | undefined;
/** HTML и service worker: ни браузер, ни прокси не должны отдавать копию, не спросив сервер. */
export declare const NO_STORE_HTML = "no-cache, no-store, must-revalidate";
/** Правила из опций модуля. Компилируются один раз: результат зовут на каждый ответ сервера. */
export declare function createCachePolicy(paths: CachePaths): CachePolicy;
export interface CacheDecision {
    /** Вид пути (`createCachePolicy`). */
    kind: CacheKind | undefined;
    /** Статус готового ответа. */
    status: number;
    /** У готового ответа уже есть `Cache-Control`: ручка, `routeRules` проекта или Nitro/Nuxt поставили свой. */
    hasCacheControl: boolean;
    /** Запрос принимает `text/html`: навигация браузера. */
    acceptsHtml: boolean;
}
/**
 * `Cache-Control`, который модуль ставит ответу, или `undefined` — не трогать.
 *
 *   - Запрос принимает `text/html` → `no-cache, no-store, must-revalidate` при любом статусе и поверх заголовка ручки,
 *     как и в 0.x: HTML защищён от эвристического кеша Safari, а документ второго пути (маркер `sdg-retry`) не оседает в
 *     кеше как страница без маркера.
 *   - Иначе значение по умолчанию по виду пути — api: `no-store`; immutable: `public, max-age=31536000, immutable`; html:
 *     `no-cache, must-revalidate`; service worker: `no-cache, no-store, must-revalidate` — и только если ответа с
 *     `Cache-Control` ещё нет.
 *   - Ответам с ошибкой (≥ 400) значение по умолчанию не ставится: их `Cache-Control` решают Nitro и Nuxt, а `immutable`
 *     на 404 несуществующего чанка закрепил бы отсутствие файла на год.
 */
export declare function resolveCacheControl({ kind, status, hasCacheControl, acceptsHtml }: CacheDecision): string | undefined;
