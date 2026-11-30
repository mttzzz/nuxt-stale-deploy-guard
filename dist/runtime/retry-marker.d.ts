export declare const RETRY_MARKER_KEY = "sdg-retry";
/** Есть ли в query ключ маркера (значение любое, в том числе пустое). `search` — с ведущим `?` или без. */
export declare function hasRetryMarker(search: string): boolean;
/**
 * Цель с маркером: путь, прочие query и hash сохраняются, маркер встаёт в конец query (до hash), уже имеющийся
 * маркер не дублируется и не меняется. Та же сборка адреса, что и у `retryUrl` в inline-скрипте.
 */
export declare function withRetryMarker(target: string, kind: string): string;
