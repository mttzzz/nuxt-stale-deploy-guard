# @mttzzz/nuxt-stale-deploy-guard

Nuxt module (Nuxt 4.7+, Nitro v3 only): Cache-Control headers + verify-before-reload chunk guard for SPA deploys.

Решает проблему: SPA (`ssr: false`) после деплоя iOS Safari эвристически кеширует
HTML, который ссылается на удалённые `/_nuxt/<hash>.js` чанки → 404 → белый экран.

## Установка

```bash
bun add github:mttzzz/nuxt-stale-deploy-guard#main
```

Пакет ставится с GitHub, `dist/` лежит в git. В `bun.lock` фиксируется коммит; `bun update @mttzzz/nuxt-stale-deploy-guard` берёт новую `main`. Релизы помечены тегами `vX.Y.Z`.

### Требования (с 1.0.0)

Версия 1.x работает только на **Nitro v3**: Nuxt ≥ 4.7 с `nitro` в `dependencies` проекта (или Nuxt 5, где Nitro v3 — штатный
сервер). Nuxt выбирает сервер по `package.json` проекта: `nitro` — Nitro v3, `nitropack` — Nitro v2. На хосте с Nitro v2
`setup` модуля бросает ошибку с этим объяснением — модуль не остаётся молча без заголовков и второго пути. На Nuxt < 4.7
модуль отключает сам Nuxt с предупреждением о несовместимости (ошибкой оно становится с
`experimental.enforceModuleCompatibility: true`). Для Nitro v2 оставайтесь на 0.10.x
(`github:mttzzz/nuxt-stale-deploy-guard#v0.10.0`).

Серверная часть нативная: слой совместимости с Nitro v2 (`nitroLegacy`) модулю не нужен, `h3` v1 и `nitropack` он не
импортирует. Заголовки ставит плагин Nitro (`nitro`), второй путь — плагин рендерера Nuxt (`nuxt/server`); в
`meta.compatibility` заявлено `nuxt: '>=4.7.0'` и `server: 'nitro3'`.

### Миграция с 0.x

От проекта, который переходит на Nitro v3, модуль не требует ничего, кроме новой версии: опции, `routeRules`, клиентская
часть, события и маркер `sdg-retry` прежние. Внутри поменялось:

- заголовки ставит плагин Nitro v3: `x-app-build-id` — хук `request`, `Cache-Control` по умолчанию — хук `response`; в 0.x
  это были хуки `request` и `beforeResponse` Nitro v2 и ключи `headers` в `routeRules`, которые модуль добавлял сам;
- **`Cache-Control` — значение по умолчанию, а не `routeRules`.** Модуль больше не добавляет в `routeRules` ничего: Nitro v3
  применяет правило `headers` после ручки и оно перекрыло бы заголовок ручки (файлы, образцы голосов, `/metrics`).
  Ручка со своим `Cache-Control` теперь его сохраняет, как на Nitro v2 (причины и правила — «Cache-Control и
  build-id»);
- второй путь «через origin» живёт в плагине рендерера Nuxt (`addRendererPlugin`, хук `render:document`), а не в хуке
  Nitro v2 `render:response`; поведение то же (см. «Второй путь»);
- из `dependencies` ушёл `h3`, `@nuxt/kit` — `^4.7.0`, `peerDependencies.nuxt` — `>=4.7.0`.

## Использование

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@mttzzz/nuxt-stale-deploy-guard'],
})
```

С опциями:

```ts
export default defineNuxtConfig({
  modules: ['@mttzzz/nuxt-stale-deploy-guard'],
  staleDeployGuard: {
    buildIdHeader: 'x-app-build-id',
    pollIntervalMs: 60_000,
    apiPaths: ['/api/**'],
  },
})
```

## Sentry filter (sub-export)

```ts
// app/plugins/sentry.client.ts
import { createSentryStaleChunkFilter, STALE_CHUNK_PATTERNS } from '@mttzzz/nuxt-stale-deploy-guard/sentry'

Sentry.init({
  ignoreErrors: [...STALE_CHUNK_PATTERNS],
  beforeSend: createSentryStaleChunkFilter(),
})
```

Sub-export не тянет за собой `@sentry/*` — типы структурные, фильтр работает с любым
event-shape, имеющим `breadcrumbs`.

`STALE_CHUNK_PATTERNS` — список сбоев ЗАГРУЗКИ чанка: `Failed to fetch dynamically imported module`,
`error loading dynamically imported module`, `Importing a module script failed`, `Couldn't resolve component` и (с
0.10.0) `Unable to preload CSS` — сбой стиля маршрута у Vite. Ошибка ИСПОЛНЕНИЯ модуля (TypeError в теле чанка) под
шаблоны не попадает: guard её не трогает, и настоящая ошибка идёт в Sentry (см. «Ошибки исполнения модуля»).

## Что делает

- Ставит `Cache-Control` по умолчанию серверным плагином (не через `routeRules`: см. «Cache-Control и build-id»), только
  ответу без своего заголовка и не ошибке (≥ 400):
  - `/**` → `no-cache, must-revalidate`
  - `/_nuxt/**` → `public, max-age=31536000, immutable`
  - `/api/**` → `no-store`
  - `/service-worker.js` → `no-cache, no-store, must-revalidate` и `Service-Worker-Allowed: /`
  - запрос с `Accept: text/html` (навигация браузера) → `no-cache, no-store, must-revalidate` поверх всего
- Эмитит `x-app-build-id` header на каждый response — рендерера, API, статики и ошибок (плагин Nitro v3, хук `request`).
- Сбой чанка/entry ДО `app:mounted` (первая загрузка страницы) ведёт inline-скрипт из head, без HEAD-проб:
  один автоповтор страницы с маркером `sdg-retry` в URL, а если и он не помог — экран «Страница не загрузилась»
  с кнопкой и событие `retry-failed` (см. «Мёртвая первая загрузка» ниже). Автоповтор один на цепочку сбоя: если
  страницу только что (cooldown guard'а, 10 с) открыл reload самого guard'а, повтора нет — сразу экран. Если задан
  runtime `app.cdnURL`, повтор идёт вторым путём — с ассетами с собственного origin (см. «Второй путь»).
- Остановленную загрузку (с 1.1.0: «Стоп», Esc, `window.stop()` или браузер оборвали загрузку документа, когда
  entry уже пришёл, но не исполнился — `readyState` `complete` без `DOMContentLoaded`, вкладка мертва без единой ошибки)
  повторяет один раз с маркером `sdg-retry=stopped` — в момент, когда вкладка становится видимой (см. «Остановленная
  загрузка»).
- После монтирования ловит `vite:preloadError`, `app:chunkError`, `vue:error`, `unhandledrejection`, `error` →
  серия HEAD-проб на текущий путь (4 через 400 мс, cache-buster `sdg-probe`) → если ХОТЬ ОДНА
  увидела чужой build-id → reload через `reloadNuxtApp`. Reload только по доказательству, что
  вкладка сломана: работающую вкладку модуль сам не перезагружает.
- Переход на маршрут, упавший после монтирования на загрузке чанка (`router.onError`: `Couldn't resolve component`
  или исходная ошибка импорта), сразу перезагружает вкладку на цель перехода (`reloadNuxtApp({ path })`, путь с
  `app.baseURL`) и с маркером `sdg-retry=chunk` (вторым путём, см. «Второй путь») — без HEAD-проб и при любом
  build-id. Так поступает и штатный reload Nuxt
  (`experimental.emitRouteChunkError: 'automatic'`), но он узнаёт только ошибки из `app:chunkError`, а guard гасит
  `vite:preloadError`, и Vite-хелпер отдаёт роутеру `undefined` вместо ошибки. До 0.9.2 такой переход оставался немым
  кликом: Chromium до 155 включительно держит упавший `import()` в module map документа до перезагрузки, и ссылка не
  открывалась до F5 (Sentry AI-PUSHKA-BIZ-8Q: VPN оборвал prefetch чанка). Cooldown и circuit breaker — общие с
  верификацией. Сбой чанка без перехода (prefetch, async-компонент) — как раньше: пробы и вердикт.
- Сбой ЗАГРУЗКИ чанка отличает от ошибки ИСПОЛНЕНИЯ загруженного модуля: `vite:preloadError` и `app:chunkError`
  guard обрабатывает только по `isStaleChunkError(payload)` (с 0.10.0), а TypeError из тела чанка (Safari 17.5, shiki)
  не гасит и не пробует лечить перезагрузкой — настоящая ошибка идёт в Vue и Sentry (см. «Ошибки исполнения модуля»).
- Второй путь «через origin» (с 0.10.0): плагин рендерера Nuxt на документ с маркером `sdg-retry` при заданном
  runtime `app.cdnURL` отдаёт страницу с ассетами сборки с собственного origin, а не с CDN — для клиента, до которого
  путь к CDN не работает (см. «Второй путь: документ, переживший сбой CDN»). Опций нет.
- Ошибку загрузки чанка guard глотает (`preventDefault`), поэтому каждый исход «перезагрузки не будет» —
  build-id совпал на всех пробах, cooldown, circuit breaker, нет build-id — он сообщает событием
  `app:chunk-reload-blocked` с исходной ошибкой (см. ниже). Иначе вкладка остаётся мёртвой, а в Sentry тишина.
  У упавшего перехода исходов «перезагрузки не будет» два: cooldown и circuit breaker.
- Cooldown 10s + circuit breaker (3 попытки в 5 мин): при срабатывании reload не случается, а событие
  `app:chunk-reload-blocked` называет причину.
- Опциональный проактивный poll (`pollIntervalMs > 0`): та же серия проб, но reload только когда
  ВСЕ пробы единогласно увидели один чужой build-id — флот сошёлся на новом билде. Вердикт «хоть
  одна проба» здесь ложный: в окне rolling-деплоя вкладка на новом билде видела бы старый под и
  уезжала на старый билд. О новой версии консьюмеру лучше сообщать самому
  (Nuxt `app:manifest:update` → тост), а старую вкладку с immutable-ассетами на CDN не трогать.
  Poll работает с рабочей вкладкой и ошибки не глотает, поэтому событий `app:chunk-reload-blocked` не шлёт
  ни при каком исходе, включая circuit breaker (до 0.5.0 circuit breaker poll'а событие слал).
- Добавляет в страницу inline-проверку import maps: браузер без них (iOS < 16.4) получает экран-заглушку
  вместо `500 Module specifier '#entry'` (см. ниже).
- Рисует оба экрана в палитре и с текстами проекта (`theme`, `texts`): по умолчанию — палитра ai.pushka.biz и её
  русские тексты, у каждого проекта свои (см. «Палитра и тексты экранов»).
- Следит за первой загрузкой: если приложение так и не смонтировалось за `loadTimeoutMs` (дефолт 45 с) ВИДИМОГО
  времени и экран «страница не загрузилась» не показан — событие `app:load-timeout` с диагностикой: на какой стадии
  застряла загрузка (`network` / `boot`), какие ресурсы не пришли и какие ошибки были (см. «Watchdog»).
- Не прячет документ, отрендеренный Nuxt на сервере (`<html data-sdg-ssr="">` — метку ставит серверный плагин
  модуля): там содержимое уже в HTML и читается без JS, поэтому при сбое JS скрипт не рисует оверлей, не
  перезагружает страницу и не шлёт `retry-failed`, а watchdog шлёт отчёт, только если завис стиль. SPA-оболочка
  ведёт себя как раньше (см. «SSR-документы»).

## Событие `app:chunk-reload-blocked`

`window.dispatchEvent(new CustomEvent('app:chunk-reload-blocked', { detail }))`. Смысл: guard проглотил
(или не стал обрабатывать) сбой загрузки чанка/скрипта, и перезагрузки не будет. Подписчик — код приложения
(отчёт в Sentry, error-boundary и т.п.); модуль событие сам не потребляет.

```ts
globalThis.addEventListener('app:chunk-reload-blocked', (event) => {
  const { detail } = event as CustomEvent<{ reason: string; error?: unknown }>
  // detail.reason — причина из таблицы ниже, остальные поля — по ней
})
```

`detail` — объединение по `reason`:

| `reason`              | Когда                                                                                                                        | Поля                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `not-stale`           | реактивная верификация: ни одна проба не увидела чужой build-id — чанк сломан не деплоем                                     | `error`, `probes: string[]`, `buildId: string`                       |
| `circuit-breaker`     | реактивная верификация или упавший переход хотели reload, circuit breaker запретил (у перехода `probes: []`)                 | `error`, `probes`, `buildId`, `attempts: number`, `windowMs: number` |
| `cooldown`            | реактивная верификация или reload упавшего перехода пропущены: идёт cooldown после reload, а чанк упал уже на новой странице | `error`, `buildId`                                                   |
| `no-build-id`         | реактивная верификация пропущена: у клиента нет build-id                                                                     | `error`                                                              |
| `unsupported-browser` | inline-скрипт: браузер без import maps, приложение не стартует (см. ниже)                                                    | `missing: 'importmap'`                                               |
| `retry-failed`        | inline-скрипт: страница не загрузилась до `app:mounted` и после автоповтора (см. «Мёртвая первая загрузка»)                  | `kind: 'chunk' \| 'entry'`, `error?`, `url?`                         |

`error` — исходная ошибка/значение, запустившее верификацию: payload `vite:preloadError`, `reason`
`unhandledrejection`, `error ?? message` события `error`, ошибка `vue:error`/`app:error`, `error` из хука
`app:chunkError` (`{ error }`), ошибка `router.onError` у упавшего перехода. Ключ есть всегда, значение может быть
`undefined`. `probes` — build-id каждой пробы (пустая строка — проба упала или ответила без заголовка).

У `retry-failed`: `kind` — что не загрузилось (`'chunk'` — чанк страницы, динамический импорт; `'entry'` —
`<script type="module" src>` точки входа); `error` — payload `vite:preloadError` или ошибка из хука/слушателя
плагина, если она есть (у `entry` её нет: событие `error` скрипта ошибки не несёт, ключа в detail нет);
`url` — адрес не загрузившегося скрипта entry. Событие приходит ровно один раз за загрузку страницы. «После
автоповтора» значит: в URL есть маркер `sdg-retry` либо страницу меньше cooldown'а назад открыл reload guard'а
(см. «Мёртвая первая загрузка»).

`cooldown` — про сбой ПОСЛЕ `app:mounted` на новой странице (и до него, когда скрипта нет: dev, старый HTML). В проде
до монтирования такую страницу ведёт скрипт, и тот же сбой приходит как `retry-failed`.

Событие НЕ шлётся:

- при reload — вкладку лечит сам reload;
- вердиктом серии проб, если, пока она шла, упавший переход уже перезагрузил вкладку на свою цель;
- когда вызов упёрся в идущую верификацию (`verifyInFlight`): свой исход отправит она;
- в cooldown страницы, которая сама вызвала reload: вкладка доживает до выгрузки, и хвостовые ошибки чанков —
  ещё старая страница (иначе каждая устаревшая вкладка слала бы событие на каждом деплое);
- poll-вердиктом (`pollIntervalMs > 0`) — ни при каком исходе, включая его circuit breaker;
- для первого сбоя загрузки страницы (автоповтор с `sdg-retry`): `retry-failed` приходит, только когда повтор не помог;
- на SSR-документе (метка `data-sdg-ssr` на `<html>`): сбой до `app:mounted` скрипт поглощает молча — ни `retry-failed`,
  ни экрана (см. «SSR-документы»).

События `unsupported-browser` и `retry-failed` приходят до старта приложения (Nuxt-плагины не запускаются вовсе
или ещё не зарегистрированы, Sentry SDK может быть не инициализирован), поэтому слушать их должен ранний
inline-скрипт в `<head>` (`tagPosition: 'head'`), а не клиентский плагин.

## Экран для браузеров без import maps

Nuxt 4.1+ кладёт entry в `<script type="importmap">` под ключом `#entry`, страницы-чанки импортируют
`"#entry"`. Браузер без import maps (Safari и iOS < 16.4, Firefox < 108) разрешить его не может: страница
падает на `500 Module specifier '#entry' does not start with "/", "./", or "../"`, guard эту ошибку молча
глотает, а `ignoreErrors` в Sentry режет её. Прод-инцидент ai.pushka.biz 15.10.2026: iPhone на iOS 16.0.2.

Модуль добавляет в `app.head.script` inline-скрипт (`tagPosition: 'bodyClose'`, ключ
`stale-deploy-guard-importmap-check`, исходник — `src/runtime/importmap-check.ts`). Только в проде
(`!nuxt.options.dev`), без опций. На bodyClose `<script type="importmap">` из head уже в DOM, а скрипт
исполняется во время парсинга — раньше deferred module-скриптов entry.

Что делает скрипт:

1. На странице нет `script[type="importmap"]` (Nuxt < 4.1, `experimental.entryImportMap: false`, сборка с
   целями без поддержки import maps) — выходит, страница не затронута.
2. `HTMLScriptElement.supports('importmap') === true` — выходит. Метода нет или он вернул не `true` — браузер
   без import maps.
3. Вызывает `window.stop()`: парсер прерывается, module-скрипты entry не исполняются, **приложение не
   стартует** (ни hydration, ни Sentry SDK). Перед остановкой скрипт помечает общее состояние
   (`window.__sdgDeadLoad.takenOver`): `error` оборванных остановкой скриптов entry не будят скрипт «страница
   не загрузилась» (см. ниже).
4. Шлёт `app:chunk-reload-blocked` с `{ reason: 'unsupported-browser', missing: 'importmap' }` — именно после
   остановки: запрос-отчёт, начатый слушателем уже после `window.stop()`, ею не обрывается ни в каком движке.
5. Рисует экран на всю страницу (fixed, `z-index: 2147483647`):
   - iPhone/iPad (`iPhone|iPad|iPod` в UA либо `Macintosh` + `maxTouchPoints > 1`): «Версия iOS устарела»,
     «Нужна iOS 16.4 или новее: Настройки → Основные → Обновление ПО. Другой браузер на этом устройстве не
     поможет.» и «Если обновление недоступно, скопируйте ссылку и откройте её на компьютере.»;
   - остальные: «Браузер устарел», «Обновите браузер или откройте эту ссылку в другом браузере.»;
   - адрес страницы в поле только для чтения и кнопка «Скопировать ссылку» (`navigator.clipboard.writeText`,
     фолбэк — выделить поле и `document.execCommand('copy')`); после успеха «Ссылка скопирована», при отказе —
     «Не удалось скопировать — выделите адрес вручную».

Оформление — палитра проекта: по умолчанию палитра ai.pushka.biz (тёмная — фон `#1d161e`, акцент `#c084fc`;
светлая при `html.light` (класс `@nuxtjs/color-mode`) или, если на `<html>` нет `.dark`, при
`prefers-color-scheme: light` — фон `#ffffff`, акцент `#9333ea`). Свои цвета и свои строки — опции `theme` и
`texts` (см. «Палитра и тексты экранов»). Маркеры для интеграционных проверок: корневой элемент оверлея несёт
атрибут `data-sdg-unsupported`, кнопка — настоящий `<button type="button">`.

Скрипт написан на синтаксисе ES5 (разбирается любым древним браузером), DOM строится через
`createElement`/`textContent`. Это inline-скрипт — как и inline-payload самого Nuxt: при строгом CSP ему нужен
nonce/hash. Известное ограничение: Chrome/Edge 89–95 поддерживают import maps, но не имеют
`HTMLScriptElement.supports` (появился в 96) — их «метода нет» тоже приводит к экрану.

## Мёртвая первая загрузка: автоповтор и экран «Страница не загрузилась»

Проблема (Sentry KP-MODMB-COM-1H). Nuxt-плагин `nuxt:router` (`enforce: 'pre'`) запускает первую навигацию внутри
собственного setup, поэтому динамический импорт чанка страницы падает РАНЬШЕ, чем зарегистрированы плагин guard и
плагин Sentry. Ретрай в `app:created` может пройти, но Nuxt уже показал «500 — Failed to fetch dynamically imported
module» и не убирает страницу ошибки (`clearError` в `afterEach` пропускается, пока `isHydrating`). Итог: одна
транзитная ошибка сети = мёртвая вкладка без кнопки, без HEAD-проб и без события в Sentry; до guard доходит только
двойной сбой, и тогда пробы видят «билд актуален» и не перезагружают.

Модуль добавляет в `app.head.script` ещё один inline-скрипт (`tagPosition: 'head'`, числовой `tagPriority: -1`,
ключ `stale-deploy-guard-dead-load`, исходник — `src/runtime/dead-load.ts`). Только в проде (`!nuxt.options.dev`),
без опций. Он стоит в HTML раньше entry `<script type="module">` (сразу после import map Nuxt, если она есть):
слушатели готовы до того, как entry начнёт грузиться.

Область — только сбои ДО `app:mounted`. После монтирования всё работает как раньше: HEAD-пробы,
verify-before-reload, reload упавшего перехода на цель, события `not-stale` / `circuit-breaker` / `cooldown` /
`no-build-id`.

Триггеры (первый сбой за загрузку страницы побеждает, остальные игнорируются):

| Источник                                                                                                                                                               | `kind`  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| событие window `vite:preloadError`, если payload — сбой ЗАГРУЗКИ (`STALE_CHUNK_PATTERNS`), а не ошибка исполнения модуля                                               | `chunk` |
| сбой в хуках и слушателях клиентского плагина: `app:chunkError`, `app:error`, `vue:error`, `unhandledrejection`, `error`, `router.onError` (тот же фильтр stale-chunk) | `chunk` |
| `error`, пойманный на window в фазе capture, цель которого — `<script type="module" src>`                                                                              | `entry` |

Ошибки `<link>` (modulepreload, stylesheet) игнорируются. HEAD-проб нет: скрипт реагирует сразу.

Защита от петли — маркер `sdg-retry` в query URL (значение `chunk` или `entry` — что не загрузилось; `stopped` — повтор
остановленной загрузки, см. «Остановленная загрузка»):

1. Сбой на URL БЕЗ маркера (и вкладку не перезагружал guard, см. п. 3) → оверлей «Загружаем страницу…»
   (`data-sdg-state="loading"`) и `location.replace` на тот же URL + `sdg-retry=<kind>`: путь, прочие query и hash
   сохраняются. Смена URL заодно обходит HTTP-кеш устаревшего HTML, а маркер включает второй путь: при заданном
   `app.cdnURL` сервер отдаёт такую страницу с ассетами с собственного origin (см. «Второй путь»).
2. Сбой на URL, где маркер уже есть (любое значение) → экран «Страница не загрузилась» (`data-sdg-state="failed"`):
   заголовок `<h1>`, подсказка «Проверьте подключение к интернету и нажмите «Обновить».» и настоящая кнопка
   `<button type="button">` «Обновить» — `location.reload()`, маркер остаётся: одно нажатие = одна попытка.
3. Сбой на странице, которую открыл reload guard'а: guard пишет в sessionStorage штамп `chunk-reload:last-reload-at`
   перед перезагрузкой (его cooldown — 10 с), скрипт читает штамп в момент сбоя. Штамп моложе cooldown'а — автоповтор
   уже потрачен (им был reload guard'а), и сбой идёт на тот же экран «не загрузилась» и `retry-failed`, а не на второй
   reload через долю секунды после первого. Если этот reload был вердиктом проб (чужой build-id), маркера в URL нет:
   «Обновить» — обычная перезагрузка, и её результат разбирается по правилам первой загрузки. Reload упавшего перехода
   несёт маркер `sdg-retry=chunk` сам: тогда экран — как после автоповтора. Штамп отсутствует, не число, старше cooldown'а или
   sessionStorage недоступен (SecurityError в WebView) — п. 1.
4. После успешного `app:mounted` клиентский плагин сообщает скрипту `mounted()` и убирает из адреса только ключ
   `sdg-retry` через `router.replace` (прочие query и hash на месте).

Оформление — как у экрана для браузеров без import maps (общие хелперы — `src/runtime/inline-screen.ts`): fixed
на весь экран (`z-index: 2147483647`), палитра и тексты проекта (опции `theme`/`texts`, по умолчанию — палитра
ai.pushka.biz и её русские тексты), ES5, DOM через `createElement`/`textContent`.
Маркеры для интеграционных проверок: корневой элемент несёт атрибут `data-sdg-dead-load` и
`data-sdg-state="loading" | "failed"`. Если сработал экран «браузер без import maps»
(`window.stop()`), скрипт не делает ничего: ни повтора, ни второго экрана, ни события.

Что сообщается. На экране «Страница не загрузилась» на window ровно один раз за загрузку страницы уходит
`app:chunk-reload-blocked` с `{ reason: 'retry-failed', kind, error?, url? }` (контракт — таблица выше). Первый,
автоповторяемый сбой события не даёт. В Sentry это событие отправляет ТОЛЬКО ранний inline-beacon
`@mttzzz/nuxt-sentry`: guard ≥ 0.6.0 нужно ставить вместе с nuxt-sentry ≥ 0.11.0 — более старый nuxt-sentry
молча отбрасывает неизвестные `reason`, и сбой остаётся без отчёта.

Успешные повторы считаются по логам шлюза. Каждая попытка — запрос страницы с `sdg-retry=` в пути (в том числе
повторы кнопкой «Обновить»: маркер остаётся в URL), поэтому число попыток и их `kind` видно прямо в логах;
неуспешные приходят в Sentry событием `retry-failed`. Например, VictoriaLogs (LogsQL):

```logsql
kubernetes.container_name:=envoy "x-envoy-origin-path":~"sdg-retry=" | extract_regexp "sdg-retry=(?P<kind>[a-z]+)" from "x-envoy-origin-path" | stats by (":authority", kind) count() hits
```

Мост плагина — глобал `window.__sdgDeadLoad`: `fail(kind, error?, url?)` — сообщить о pre-mount сбое (идемпотентно),
`mounted()` — приложение смонтировано, дальше скрипт ни на что не реагирует, `handled()` — документ уже пережил
сбой (сделан автоповтор или показан экран «Страница не загрузилась»); у inline-скрипта 0.6.0 такого метода нет, и
такой документ считается не пережившим сбой — поведение прежнее. Типы и чтение моста —
`src/runtime/dead-load-bridge.ts`. Моста нет (dev, старый кешированный HTML) — плагин работает как раньше.

После автоповтора или экрана «Страница не загрузилась» клиентский плагин молчит до конца жизни документа: все
каналы (`vite:preloadError`, `app:chunkError`, `vue:error`, `app:error`, `unhandledrejection`, `error`,
`router.onError`) и poll не делают ничего, `app:mounted` не убирает маркер `sdg-retry`. Зачем: уходящий документ
живёт ещё секунды после автоповтора, а навигация обрывает загрузку CSS его страницы ошибки — сбой доходит до guard
уже после монтирования, пробы не доходят до сервера, build-id совпадает, и в Sentry уходит ложный «билд актуален»
(`not-stale`) от документа, который уже умер (Sentry KP-MODMB-COM-1H, 21.10.2026). Второе следствие — маркер
`sdg-retry` остаётся в адресе: кнопка «Обновить» на экране перезагружает страницу С маркером, одно нажатие = одна
попытка.

Ограничения:

- Inline-скрипт — как и inline-payload самого Nuxt, при строгом CSP ему нужен nonce/hash.
- Entry считается любой `<script type="module" src>`, который не загрузился до монтирования: чужие module-скрипты на
  странице получат тот же автоповтор.
- Маркер ищется в `location.search`, а плагин убирает его из query роутера: в hash-режиме vue-router
  (`#/path?query`) маркер остаётся в адресе.
- `router.replace` после монтирования меняет `route.query`: код, следящий за ним (`watch`, `useFetch({ watch })`),
  увидит одно изменение, а route middleware и хуки `page:start`/`page:finish` отработают для этой навигации ещё раз.

## Остановленная загрузка: повтор, когда вкладку открыли

Проблема (Sentry KP-MODMB-COM-1N, 02.12.2026). Edge 158 открыл карточку в фоновой вкладке: HTML и все 42 скрипта и стиля
пришли за 0,25 с, а приложение так и не стартовало — ни одного запроса к API, ни ошибки. Через 1 ч 52 мин человек
переключился на вкладку, увидел мёртвую страницу, а watchdog через 30 с видимого времени прислал «сбой при старте»:
`readyState: 'complete'`, зависших ресурсов нет, `errors: []`. Это отпечаток **остановленной загрузки**: загрузку
документа оборвали (кнопка «Стоп», Esc, `window.stop()`, сам браузер или расширение) после inline-скрипта из head, но до
запуска entry. Парсер прерван, `readyState` сразу становится `complete` (событие `readystatechange` приходит),
`DOMContentLoaded` и `load` не приходят никогда, а deferred `<script type="module">` entry не исполняется — хотя файл
уже загружен. Ни одного сбоя загрузки, ни одной ошибки: прежние пункты «Мёртвой первой загрузки» такую вкладку не
видели. Проверено в Chromium 156, Chrome 158 и Chromium 159 (e2e `test/e2e/stopped-load-spa.test.ts`): остановка
посреди разбора даёт только `readystatechange` → `complete`, остановка документа, который ждал модули, — `interactive`,
затем `complete`.

С 1.1.0 inline-скрипт «страница не загрузилась» повторяет такую страницу **один раз**:

- **Признак** — `readystatechange` с `complete`, перед которым не было `DOMContentLoaded`.
- **Когда** — в момент, когда вкладка **становится** видимой (`visibilitychange` → видима, или `pageshow` из bfcache):
  `location.replace` на тот же URL + `sdg-retry=stopped` (путь, прочие query и hash на месте) и оверлей «Загружаем
  страницу…». Не сразу: на видимой вкладке «Стоп» мог нажать сам человек, и перезагрузка поперёк его действия была
  бы чужой волей. Такая вкладка повторится, когда он уйдёт с неё и вернётся; до тех пор её видит watchdog.
- **Не повторяется**: после `app:mounted`, после уже обработанного сбоя (автоповтор `chunk`/`entry`, экран «не
  загрузилась»), на экране «браузер без import maps» (он сам зовёт `window.stop()`), на URL с маркером `sdg-retry`
  (автоповтор потрачен), если страницу только что открыл reload guard'а (штамп cooldown'а, как в п. 3 выше), на
  SSR-документе (содержимое читается без JS) и на **уходящем** документе. Навигация, начатая из страницы
  (`location.href = …`), в Chromium обрывает загрузку старого документа сразу: он получает `beforeunload`, затем
  `readystatechange` → `complete` без `DOMContentLoaded` и живёт ещё до прихода нового документа. Поэтому
  `beforeunload` и `pagehide` помечают документ уходящим, а `pageshow` из bfcache пометку снимает.
- `location.replace` бросил — документ не считается пережившим сбой, оверлея нет, watchdog отчитается как обычно.
- Слушатели (`readystatechange`, `visibilitychange`, `beforeunload`, `pagehide`, `pageshow`) снимаются на
  `app:mounted` и после повтора: работающее приложение их не несёт. `DOMContentLoaded` скрипт слушает всегда — флаг нужен
  отчёту watchdog'а.

Повтор ничего не сообщает (как и первый автоповтор сбоя): его видно по `sdg-retry=stopped` в логах шлюза (запрос выше,
`kind` — `stopped`). Если повтора не было (маркер, штамп, вкладка видима с момента остановки), отчёт watchdog'а несёт
`domContentLoaded: false` при `readyState: 'complete'` — так он отличается от зависшего старта (см. «Watchdog»).
Документ-повтор при заданном `app.cdnURL` идёт вторым путём, как и любой документ с маркером: остановленную загрузку
мог вызвать и зависший CDN, на который человек нажал «Стоп».

## Второй путь: документ, переживший сбой CDN

Проблема (Sentry AI-PUSHKA-BIZ-8Q, 9P). Приложение отдаёт ассеты сборки (`/_nuxt/`) с CDN (runtime `app.cdnURL`), а HTML
и API — со своего origin. У части клиентов путь до CDN не работает (корпоративный прокси, оператор), а до origin
работает. 25.11.2026 клиента 11 минут не пускало в приложение: каждая попытка восстановления — автоповтор страницы,
кнопка «Обновить», reload упавшего перехода — получала тот же HTML с теми же адресами на CDN и падала так же.

С 0.10.0 повтор идёт ДРУГИМ путём. Плагин рендерера Nuxt, который подключает модуль (хук `render:document`), на запрос
HTML-документа с маркером `sdg-retry` в query (любое значение) при непустом runtime `app.cdnURL` отвечает страницей, где
ассеты сборки лежат на собственном origin. Включается сам, опций нет. Без `app.cdnURL`, без маркера и для не-HTML ответа
ответ остаётся прежним байт в байт.

**Что делает сервер.** В готовом HTML переписываются ровно две вещи:

1. адреса ассетов сборки `${cdnURL}${buildAssetsDir}` → `${baseURL}${buildAssetsDir}`: стили, `modulepreload` и
   `prefetch`, entry `<script type="module" src>`, import map `#entry`. Дальше документ целиком живёт на origin: чанки
   маршрутов Vite резолвит относительно entry, стили — относительно загрузившего их модуля;
2. поле `cdnURL` в сериализованном конфиге клиента (`window.__NUXT__.config.app`) → пустая строка: клиентские
   `buildAssetsURL()` и `publicAssetsURL()` тоже идут на origin.

```text
<!-- GET /?sdg-retry=entry, app.cdnURL = https://cdn.example.com — до правки ответ был такой же, как и без маркера -->
<script type="importmap">{"imports":{"#entry":"https://cdn.example.com/_nuxt/B8LKD0nC.js"}}</script>
<link rel="stylesheet" href="https://cdn.example.com/_nuxt/entry.0N8X_cIM.css" crossorigin>
<script type="module" src="https://cdn.example.com/_nuxt/B8LKD0nC.js" crossorigin></script>
<script>window.__NUXT__.config={…,app:{baseURL:"/",buildAssetsDir:"/_nuxt/",cdnURL:"https://cdn.example.com"}}</script>

<!-- после правки -->
<script type="importmap">{"imports":{"#entry":"/_nuxt/B8LKD0nC.js"}}</script>
<link rel="stylesheet" href="/_nuxt/entry.0N8X_cIM.css" crossorigin>
<script type="module" src="/_nuxt/B8LKD0nC.js" crossorigin></script>
<script>window.__NUXT__.config={…,app:{baseURL:"/",buildAssetsDir:"/_nuxt/",cdnURL:""}}</script>
```

Остальное не трогается: другие адреса на тот же хост (файлы пользователей, public-файлы, `preconnect` на CDN) и
содержимое страницы. Правило берёт `app.cdnURL`, `app.baseURL` и `app.buildAssetsDir` из runtime-конфига — те же поля, из
которых рендерер Nuxt строит адреса.

**Триггеры** — любой повтор страницы, у которого в URL оказывается маркер:

| Источник                                                                                              | Маркер                                                                           |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| автоповтор inline-скрипта «мёртвая первая загрузка» (сбой чанка/entry до `app:mounted`)               | `sdg-retry=chunk` или `sdg-retry=entry` — ставит скрипт                          |
| повтор остановленной загрузки, когда вкладку открыли (`readyState` `complete` без `DOMContentLoaded`) | `sdg-retry=stopped` — ставит скрипт                                              |
| кнопка «Обновить» на экране «Страница не загрузилась»                                                 | маркер уже в URL: `location.reload()` его не убирает                             |
| reload guard'а после упавшего перехода (`handleFailedNavigation`: чанк маршрута не загрузился)        | `sdg-retry=chunk` к цели; прочие query и hash на месте, имеющийся не дублируется |

Не триггеры: reload по доказанному чужому build-id (`verifyAndReload`, poll) — страница уходит на свежую сборку, и
путь до CDN тут ни при чём; сбой prefetch чанка без перехода — вкладка жива, нужен только вердикт проб.

**Срок жизни — один документ.** Ни cookie, ни состояния на сервере или в браузере. После `app:mounted` клиентский плагин
убирает маркер из адреса (`router.replace`), но загруженный документ остаётся на origin до выгрузки; F5 и новая вкладка
снова начинают с CDN. Маркер в URL значит и «автоповтор потрачен»: повторный сбой до монтирования на такой странице —
сразу экран «Страница не загрузилась».

**Принятая дыра: окно роллинга.** Документ на втором пути в окне rolling-деплоя (около 1,5 мин на выкатку) может
спросить у пода чанк другого билда и получить 404: под отдаёт `/_nuxt/` только своего билда, а из бакета CDN под ничего не
добирает. Такой сбой лечит обычная цепочка: после монтирования — пробы build-id и reload, до монтирования — экран.

Ограничения:

- Хук `render:document` видит документ, который рендерер Nuxt собирает на каждый запрос: SPA-оболочку (`ssr: false` —
  глобальный и через `routeRules`), SSR-страницу и страницы ошибок. Предрендеренный HTML (`nuxt generate`,
  `routeRules.prerender`) отдаёт статика, до рендерера он не доходит; потоковый SSR (`routeRules.streaming`, Nuxt 4.5+)
  идёт хуками `render:html` и `render:html:chunk`, а `render:document` не зовётся, — такой документ не переписывается и
  идёт прежним путём.
- HTTP-заголовок `Link` и Early Hints (`103`) с preload-подсказками несут адреса CDN и не переписываются. Это подсказки:
  их сбой страницу не ломает.
- Адреса payload'а (`_payload.json` при `payloadExtraction`: `routeRules.isr`/`cache` и prerender) строятся от
  `app.cdnURL`/`app.baseURL`, а не от `buildAssetsDir`, и не переписываются.
- Кеш HTML перед сервером, игнорирующий query, вернёт страницу без переписывания: модуль отдаёт HTML с `no-store`, а такой
  кеш — настройка самого проекта.
- Маркер — часть контракта модуля (`sdg-retry`, любое значение): чужой параметр с таким именем включит второй путь.

Почему хук `render:document`, а не `render:html` — шапка `src/runtime/server/renderer.ts`: он получает готовый документ
одной строкой (после всех `render:html`, в том числе чужих) с `<head>`, import map и inline-конфигом, а адрес entry в
import map рендерер кеширует на всё время своей жизни, так что подменить его до рендера на один запрос нельзя. Хука
`render:response`, на котором стоял модуль до 1.0.0, в Nitro v3 нет: его эмулирует лишь слой совместимости
`nitroLegacy`, а модуль на нём не держится. Правила переписывания — `src/runtime/origin-fallback.ts`. Проверено e2e на
прод-сборках Nuxt 4.7.0 + Nitro 3.0.261103-rc: SPA-оболочка (глобальный `ssr: false` и `routeRules.ssr: false`) и
SSR-документ (адрес CDN с путём и хвостовым слэшем), а в настоящем Chromium — CDN лежит с первой загрузки, CDN падает на
смонтированной странице, сбой стиля, ошибка исполнения модуля.

## Ошибки исполнения модуля: guard их не трогает

Проблема (Sentry AI-PUSHKA-BIZ-8Q, Safari 17.5). Vite шлёт в событие `vite:preloadError` не только сбой ЗАГРУЗКИ
динамического импорта, но и любую ошибку, которую загруженный модуль бросил при ИСПОЛНЕНИИ: модуль shiki в Safari 17.5
упал на `.bytes is not a function`. Guard глотал её (`preventDefault`) и отчитывался «чанк не загрузился, билд
актуален» (`not-stale`), Vite отдавал `undefined`, и следом падала производная ошибка `e.instantiator`. Настоящей ошибки
в Sentry не было.

С 0.10.0 guard действует на `vite:preloadError` и на хук `app:chunkError` (Nuxt пересылает в него тот же payload) ТОЛЬКО
для сбоя загрузки: `isStaleChunkError(payload)` — шаблоны `STALE_CHUNK_PATTERNS`, включая новый `Unable to preload CSS`
(сбой `<link rel="stylesheet">` у Vite: без него сбои стилей перестали бы обрабатываться). Иначе — тишина: событие не
гасится, пробы и reload не запускаются, мост inline-скрипта не зовётся и `not-stale` не шлётся. Vite бросает настоящую
ошибку дальше, она доходит до Vue и Sentry.

Тот же фильтр — у inline-скрипта «мёртвая первая загрузка»: его слушатель `vite:preloadError` обрабатывает только сбой
загрузки. `source` и `flags` шаблонов вшиты в текст скрипта из `STALE_CHUNK_PATTERNS` (равенство держит тест; в браузере
без флага `u` шаблон собирается без него). Ошибка исполнения до монтирования не даёт ни автоповтора, ни экрана
«Страница не загрузилась», ни `retry-failed`; событие без payload тоже пропускается.

Штатный reload Nuxt (`experimental.emitRouteChunkError: 'automatic'`, дефолт) этим не отключается: он перезагружает
вкладку на цель упавшего перехода при ЛЮБОМ `vite:preloadError`, в том числе при ошибке исполнения. Это делает Nuxt, а не
guard (у его reload нет маркера `sdg-retry`); на странице ошибки после него будет настоящая ошибка.

## SSR-документы: содержимое не прячем

Модуль написан для SPA, но Nuxt умеет рендерить на сервере часть страниц: приложение — SPA, а публичная страница —
настоящий SSR (`ssr: true` и `routeRules`, например `'/**': { ssr: false }`, `'/card/**': { ssr: true }`). Если у такого
документа не загрузился JS, страница не мертва: содержимое уже в HTML и читается, обычные ссылки (`<a href>`) работают
без JS. Оверлей «Загружаем страницу…» / «Страница не загрузилась» и автоперезагрузка накрыли бы работающую страницу,
поэтому на SSR-документе inline-скрипт из «Мёртвая первая загрузка» её не трогает. Так с 0.9.0.

**Метка.** В проде (`!nuxt.options.dev`, там же, где inline-скрипты) модуль подключает серверный Nuxt-плагин
`src/runtime/plugin.server.ts` (`mode: 'server'`): через `useHead({ htmlAttrs })` он ставит на `<html>` атрибут
`data-sdg-ssr=""`. Inline-скрипт читает его **один раз при старте** (атрибуты `<html>` разобраны раньше head-скриптов) и
дальше от атрибута не зависит: поздние правки `<html>` другим кодом ничего не меняют (клиентский unhead метку не
снимает — он убирает только свои атрибуты, и после гидрации она остаётся в DOM). Плагины Nuxt исполняются
только там, где на сервере создаётся приложение. SPA-оболочка (`ssr: false` — глобальный или `routeRules.ssr: false`,
запрос с заголовком `x-nuxt-no-ssr`) собирается рендерером без запуска приложения: метки в ней нет, и всё работает как
раньше. Проверено по исходникам Nuxt (`nuxt` 4.7.0: `dist/runtime/server/renderer/build-files.js`, сервер Nitro v3;
`@nuxt/nitro-server` 4.4.2 и 4.5.2: `dist/runtime/utils/renderer/build-files.mjs`): `getRenderer` отдаёт `getSPARenderer()`,
если `NUXT_NO_SSR || ssrContext.noSSR`, и только `getSSRRenderer()` вызывает серверный entry. Границу держат e2e-тесты
на прод-сборках фикстур `default` (`ssr: false`), `ssr` и `hybrid` (одна сборка с маршрутами обоих видов).

**Что меняется на документе с меткой:**

| Ситуация                                                     | SPA-оболочка (без метки)                                 | SSR-документ (с меткой)                                     |
| ------------------------------------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------- |
| Сбой чанка или entry до `app:mounted`, в URL нет `sdg-retry` | оверлей «Загружаем страницу…» и `location.replace`       | ничего: ни оверлея, ни перезагрузки, ни события             |
| То же на URL с `sdg-retry`                                   | экран «Страница не загрузилась» и событие `retry-failed` | ничего: ни экрана, ни события                               |
| `handled()` после такого сбоя                                | `true`                                                   | `true`: клиентский плагин молчит                            |
| Watchdog: зависли только скрипты                             | `app:load-timeout`                                       | тишина                                                      |
| Watchdog: завис стиль (`<link rel="stylesheet">`)            | `app:load-timeout`                                       | `app:load-timeout`: отрисовка заблокирована, страница пуста |

Сбой на SSR-документе помечает документ пережившим сбой и больше ничего не делает: `handled()` → `true`, и клиентский
плагин молчит до конца жизни документа — ни HEAD-проб, ни reload, ни `not-stale` (как после автоповтора в SPA).
Ошибка чанка по-прежнему глотается (`preventDefault`): страница остаётся такой, какой её отрисовал сервер. `kind`
поглощённого сбоя, если потом всё же придёт отчёт watchdog'а, попадёт в его `detail`.

Watchdog на SSR-документе решает в момент порога: зависший стиль — это критичный `<link rel="stylesheet">` (не
`alternate`, не `disabled`, `media` подходит) без записи Resource Timing; смотрят ВСЕ зависшие ресурсы, а не только пять
из `detail.pending`. Нет Resource Timing, он бросил или DOM не читается — зависших не определить, и SSR-документ молчит.
Формат `detail` тот же, что и у SPA-оболочки (`LoadTimeoutDetail`), контракт события не менялся.

Ограничения:

- Метку читает только скрипт «страница не загрузилась». Экран «браузер без import maps» её не учитывает: если цели
  сборки поддерживают import maps и в странице есть `<script type="importmap">`, браузер без них увидит экран и на
  SSR-документе.
- В dev плагин не подключается: inline-скриптов там нет, метку читать некому.
- Метка — часть контракта модуля: свой `data-sdg-ssr` на `<html>` SPA-оболочки отключит для неё экран и автоповтор.

## Палитра и тексты экранов

Оба inline-экрана модуля («браузер без import maps» и «страница не загрузилась») рисуются в палитре и с текстами
проекта: «в каждом проекте своя палитра». Значения запекаются в текст inline-скрипта на этапе сборки — скрипт
исполняется до старта приложения и `runtimeConfig` не читает.

- `theme` — палитра: `{ dark?: {...}, light?: {...} }`, поля `bg`, `fg`, `muted`, `accent`, `onAccent`, `line`,
  `fieldBg`. Тёмная тема по умолчанию, светлая — при `html.light` (класс `@nuxtjs/color-mode`) или, если на
  `<html>` нет `.dark`, при `prefers-color-scheme: light`. Любое поле переопределяется по отдельности: не задал —
  взяли дефолт (палитра ai.pushka.biz: тёмная `#1d161e`/`#c084fc`, светлая `#ffffff`/`#9333ea`).
- `texts` — тексты: заголовки, подсказки, кнопки, `aria-label` поля с адресом и сообщения после копирования
  ссылки. Любую строку можно переопределить по отдельности; `unsupportedIosAdvice` — массив абзацев, и
  пользовательский массив **заменяет** дефолтный (а не дополняет его).

Пример — синяя палитра kp (brand `#24a4ff`, primary 500 `#0086ec`) и свои тексты:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@mttzzz/nuxt-stale-deploy-guard'],
  staleDeployGuard: {
    theme: {
      dark: {
        bg: '#0b1220',
        fg: '#eaf2ff',
        muted: '#9fb4d4',
        accent: '#24a4ff',
        onAccent: '#0b1220',
        line: '#24344f',
        fieldBg: '#111a2b',
      },
      light: {
        bg: '#f5f9ff',
        fg: '#0b1220',
        muted: '#4a5b76',
        accent: '#0086ec',
        onAccent: '#ffffff',
        line: '#d6e4f7',
        fieldBg: '#ffffff',
      },
    },
    texts: {
      failedTitle: 'Страница не открылась',
      failedAdvice: 'Проверьте интернет и нажмите «Обновить».',
      reload: 'Обновить',
    },
  },
})
```

Проект, который ничего не переопределяет, получает ровно ту же картинку, что и до 0.7.0: дефолты — палитра
ai.pushka.biz и её русские тексты.

## Watchdog: приложение не загрузилось

Inline-скрипт «страница не загрузилась» (он в `<head>`, `tagPriority: -1` — раньше entry) копит **видимое** время с
момента своего исполнения. Когда накопилось `loadTimeoutMs` (дефолт 45 с), а приложение **не смонтировалось** и
пользователю **не показан** экран «страница не загрузилась» — скрипт один раз сообщает об этом событием на window:

```ts
window.dispatchEvent(new CustomEvent('app:load-timeout', { detail }))
```

Смысл: поймать «мёртвую первую загрузку» БЕЗ ошибки в консоли — зависший entry, минувший CDN, зависший стиль в
`<head>`, редирект на пустую страницу. Там, где ни один обработчик сбоя не сработал, в Sentry была тишина. А
диагностика в `detail` отвечает на следующий вопрос — _где_ именно застряла загрузка.

### Видимое время

Ждать таймером «на всё время» нельзя: у фоновой, замороженной и уснувшей вкладки таймеры спят или срабатывают с
опозданием, и отчёт «не загрузилось за 45 с» приходил от вкладки, которую никто не видел (Sentry KP-MODMB-COM-1J:
4 из 10 событий — восстановление сессии Chrome с девятью фоновыми вкладками, смонтировавшимися через 55–57 с, и
вкладка Android, замороженная на 2 мин). Поэтому скрипт считает только то, что вкладка пробыла на экране:

- раз в секунду срабатывает тик (`setInterval`) и прибавляет к счётчику `min(прошло с прошлого тика, 2 с)` — но только
  пока `document.visibilityState` не `hidden` (устаревшее `prerender` — тоже скрыта; нет свойства — вкладка видима);
- прошлый тик обновляется всегда, а `visibilitychange` при возврате во вкладку сбрасывает его заново: скрытый кусок не
  засчитывается;
- потолок в 2 с превращает «тиков не было, потом один с огромной разницей» (заморозка, сон ноутбука, скачок часов) в
  обычные 2 с, а не в десять минут «видимого» ожидания. Часы, ушедшие назад, счётчик не уменьшают;
- вкладка, которая так и не стала видимой, ничего не шлёт;
- отчёт уходит в момент достижения порога, одним событием на документ: ни дополнительных событий, ни отложенной
  отправки на `pagehide`. Тик раз в секунду, поэтому порог точен до секунды: отчёт приходит на первом тике после него;
- тик останавливается, когда приложение смонтировалось, после отчёта, на экране «страница не загрузилась» и на
  экране «браузер без import maps». `loadTimeoutMs: 0` — тика нет вовсе.

### `detail`

| Поле               | Тип                                      | Что это                                                                                                           |
| ------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `reason`           | `'load-timeout'`                         | всегда                                                                                                            |
| `timeoutMs`        | `number`                                 | порог видимого ожидания (опция `loadTimeoutMs`)                                                                   |
| `visibleMs`        | `number`                                 | сколько видимого времени накопилось к отчёту (не меньше `timeoutMs`)                                              |
| `hiddenMs`         | `number`                                 | `max(0, elapsedMs - visibleMs)`: сколько вкладка была скрыта, заморожена или спала                                |
| `elapsedMs`        | `number`                                 | сколько прошло по часам (`Date.now()`) с исполнения скрипта                                                       |
| `url`              | `string`                                 | адрес страницы                                                                                                    |
| `kind`             | `'chunk' \| 'entry'` (необязат.)         | что не загрузилось, если скрипт к тому времени уже видел сбой                                                     |
| `stage`            | `'network' \| 'boot'`                    | где застряла загрузка (правила ниже)                                                                              |
| `host`             | `string` (только при `network`)          | хост первого зависшего ресурса; зависших нет (документ ещё стримится) — `location.host`                           |
| `readyState`       | `string`                                 | `document.readyState` на момент отчёта                                                                            |
| `online`           | `boolean`                                | `navigator.onLine` (`true`, если свойства нет)                                                                    |
| `pending`          | `string[]`                               | до 5 зависших критичных ресурсов в порядке документа, каждый `host + pathname` (без query и hash), ≤ 120          |
| `pendingCount`     | `number`                                 | сколько зависших ресурсов всего                                                                                   |
| `criticalCount`    | `number`                                 | сколько критичных ресурсов в документе                                                                            |
| `vueMounted`       | `boolean`                                | в документе есть `[data-v-app]`: Vue смонтирован, но плагин guard так и не вызвал `mounted()`                     |
| `domContentLoaded` | `boolean`                                | `DOMContentLoaded` уже был; `false` при `readyState: 'complete'` — загрузку остановили до запуска entry (с 1.1.0) |
| `errors`           | `{ message: string; source?: string }[]` | первые три ошибки до монтирования (см. ниже)                                                                      |

Тип — `LoadTimeoutDetail` в `src/runtime/chunk-reload-guard.ts`.

### Стадия и зависшие ресурсы

**Критичные ресурсы** — то, без чего приложение не стартует:

- `link[href]` с `rel` `stylesheet` — кроме `alternate`, `disabled` и непустого `media`, которому не отвечает
  `matchMedia(media)`;
- `link[href]` с `rel` `modulepreload`;
- `script[src]` — кроме классических (не `type="module"`) скриптов с `async` или `nomodule`. Браузер, исполняющий
  module-entry, `nomodule`-скрипты не грузит, поэтому они навсегда остались бы зависшими и могли бы стать «первым
  зависшим хостом». На `type="module"` атрибут `nomodule` не действует: такой скрипт грузится и критичен.

`prefetch`, `preload`, `icon`, `preconnect` не критичны.

**Зависший** (pending) — критичный ресурс, у которого нет записи в `performance.getEntriesByType('resource')`
(сравнение по абсолютному URL: `el.href` / `el.src` и `entry.name`). Запись появляется, когда загрузка завершилась, так
что нет записи — ресурс ещё грузится, не стартовал или упал. Нет Resource Timing или он бросил — `pending: []`,
`pendingCount: 0`; `criticalCount` считается всё равно.

**`stage`**:

- `network` — не пришли ресурсы документа: есть зависшие ИЛИ `readyState === 'loading'` (сам документ ещё стримится).
  `host` — хост первого зависшего ресурса, а если зависших нет — `location.host`. Зависший стиль в head оставляет
  `readyState` и `loading`, и `interactive` (в Chromium парсер доходит до конца разметки, если после стиля нет
  синхронных скриптов), поэтому стадию определяют зависшие ресурсы, а не один `readyState`;
- `boot` — всё пришло, а приложение не поднялось (ошибка старта, зависший top-level `await`). `host` нет.

### Ошибки до монтирования

`errors` — первые три ошибки, случившиеся ДО `app:mounted`: runtime-`error` на window (`ErrorEvent` с сообщением) и
`unhandledrejection`. `message` — `ErrorEvent.message`; у `unhandledrejection` — `reason.message`, если это строка,
иначе `String(reason)`; не длиннее 200 символов. `source` — `host + pathname:строка:колонка` из
`ErrorEvent.filename`, если он есть (у `unhandledrejection` и cross-origin «Script error.» его нет). Сбои загрузки
элементов (`<script>`, `<link>`, `<img>`) сюда не попадают: у сбоя `<script type="module">` entry есть свой канал
(автоповтор страницы).

### Примеры

Завис стиль с чужого хоста (`network`; ровно то, что утверждает тест `load-timeout-diagnostics.test.ts`):

```ts
{
  reason: 'load-timeout',
  timeoutMs: 30_000,
  visibleMs: 30_000,
  hiddenMs: 0,
  elapsedMs: 30_000,
  url: 'https://app.example.com/invite/abc?x=1#top',
  stage: 'network',
  host: 'fonts.googleapis.com',
  readyState: 'loading',
  online: true,
  pending: ['fonts.googleapis.com/css2'],
  pendingCount: 1,
  criticalCount: 5,
  vueMounted: false,
  domContentLoaded: false,
  errors: [],
}
```

Всё пришло, приложение упало при старте (`boot`):

```ts
{
  reason: 'load-timeout',
  timeoutMs: 30_000,
  visibleMs: 30_000,
  hiddenMs: 0,
  elapsedMs: 30_000,
  url: 'https://app.example.com/invite/abc?x=1#top',
  stage: 'boot',
  readyState: 'complete',
  online: true,
  pending: [],
  pendingCount: 0,
  criticalCount: 5,
  vueMounted: false,
  domContentLoaded: false,
  errors: [
    {
      message: "Uncaught TypeError: Cannot read properties of undefined (reading 'use')",
      source: 'cdn.example.com/_nuxt/entry.js:1:40213',
    },
    { message: 'Hydration failed' },
  ],
}
```

### Когда watchdog молчит

- приложение смонтировалось (клиентский плагин сообщил мосту `mounted()`);
- показан экран «страница не загрузилась» — про него уже есть событие `retry-failed`;
- сработал экран «браузер без import maps» (`window.__sdgDeadLoad.takenOver`) — про него уже есть событие
  `unsupported-browser`;
- вкладка так и не стала видимой;
- документ отрендерен на сервере (метка `data-sdg-ssr`), а среди зависших критичных ресурсов нет стиля — страница
  читается (см. «SSR-документы»).

Оверлей автоповтора («Загружаем страницу…») watchdog **не** гасит: страница должна была уйти на перезагрузку; если за
порог видимого времени не ушла — это ровно тот случай, о котором нужен отчёт (в `detail` попадает `kind` увиденного
сбоя). Отчёт за документ — ровно один. `loadTimeoutMs: 0` — watchdog выключен.

Ограничение диагностики: запись Resource Timing хранится в буфере (по умолчанию 250 записей, картинки и запросы
занимают те же места) — переполнился, и ресурсы, загруженные позже, числятся зависшими.

### Sentry

В Sentry этот отчёт отправляет **только** ранний inline-beacon `@mttzzz/nuxt-sentry` (SDK к этому моменту может
ещё не подняться, а клиентский плагин Sentry вообще не стартует, если приложение не смонтировалось). Поэтому guard
**≥ 0.8.0** ставится парой с **nuxt-sentry ≥ 0.13.0**: он раскладывает отчёты по стадиям — отдельная issue на `network`
(для неё ещё и по хосту первого зависшего ресурса) и на `boot`, а поля `detail` доезжают тегами `load.*` и контекстом
`load`. nuxt-sentry 0.12.x понимает событие, но стадий не знает: все отчёты ложатся в одну issue. Отчётов с SDK-пути
нет — дубля не получается. Версии 0.9.0 и 1.0.0 формат события не меняют (0.9.0 — только когда оно приходит: на
SSR-документе реже, см. «SSR-документы»; 1.0.0 — только серверная часть), поэтому пара остаётся прежней по содержанию:
nuxt-sentry ≥ 0.13.0, а на проекте с Nitro v3 — линейка 1.x nuxt-sentry. 1.1.0 добавляет в `detail` поле
`domContentLoaded`: тегом `load.domContentLoaded` его доносит nuxt-sentry ≥ 2.1.0, более старый поле молча пропускает
(issue и заголовок те же).

## Опции

| Опция               | Default                             | Описание                                            |
| ------------------- | ----------------------------------- | --------------------------------------------------- |
| `buildIdHeader`     | `'x-app-build-id'`                  | имя header'а с build-id                             |
| `htmlPaths`         | `['/**']`                           | пути с no-cache,must-revalidate                     |
| `immutablePaths`    | `['/_nuxt/**']`                     | immutable пути                                      |
| `apiPaths`          | `['/api/**']`                       | no-store пути                                       |
| `serviceWorkerPath` | `'/service-worker.js'`              | SW путь                                             |
| `pollIntervalMs`    | `0`                                 | проактивный poll, 0 = выкл                          |
| `cooldownMs`        | `10_000`                            | cooldown между verify                               |
| `circuitBreaker`    | `{maxAttempts:3, windowMs:300_000}` | защита от infinite reload                           |
| `theme`             | палитра ai.pushka.biz               | палитра экранов (dark/light)                        |
| `texts`             | русские тексты ai.pushka.biz        | тексты экранов                                      |
| `loadTimeoutMs`     | `45_000`                            | watchdog «не загрузилось» (видимое время), 0 = выкл |

## Cache-Control и build-id: серверный плагин, а не `routeRules`

Модуль ставит заголовки ответа сам, серверным плагином Nitro v3, и `routeRules` проекта не трогает. До 1.0.0 он добавлял в
`routeRules` ключи `headers` на `htmlPaths`, `immutablePaths`, `apiPaths` и service worker.

**Почему не `routeRules`.** Nitro v3 применяет правило `headers` ПОСЛЕ ручки, и заголовок правила заменяет одноимённый
заголовок ответа, в том числе у `Response`, которую вернула ручка (h3 v2 сливает `event.res.headers` поверх ответа; Nuxt:
[Route Rules: `headers` Apply After the Handler](https://nuxt.com/docs/5.x/getting-started/upgrade#route-rules-headers-apply-after-the-handler)).
На Nitro v2 то же правило ложилось ДО ручки, и ручка могла его переопределить. Правило `/api/**` → `no-store` затёрло бы
`Cache-Control: private, max-age=…` у ручки, которая отдаёт файл или образец голоса, а `/**` → `no-cache, must-revalidate`
— `no-store` у ручки метрик.

**Что делает плагин.** `Cache-Control` ставится ПО УМОЛЧАНИЮ, в хуке `response`, когда ответ уже собран:

| Путь (опция)                   | Значение по умолчанию                                                       |
| ------------------------------ | --------------------------------------------------------------------------- |
| `htmlPaths` (`/**`)            | `no-cache, must-revalidate`                                                 |
| `immutablePaths` (`/_nuxt/**`) | `public, max-age=31536000, immutable`                                       |
| `apiPaths` (`/api/**`)         | `no-store`                                                                  |
| `serviceWorkerPath`            | `no-cache, no-store, must-revalidate`; `Service-Worker-Allowed: /` — всегда |

- **Только если у ответа ещё нет `Cache-Control`.** Заголовок ручки (через `event.res.headers`, своей `Response` или
  ответом чужого сервера из `fetch()`) и `routeRules` проекта с `headers: { 'cache-control': … }` главнее модуля, как на
  Nitro v2.
- **Не ошибкам (≥ 400).** Их `Cache-Control` решают Nitro и Nuxt; `immutable` на 404 несуществующего чанка закрепил бы
  отсутствие файла на год. Для 304 значение ставится: это тот же ресурс.
- **Исключение — навигация браузера.** Запрос с `Accept: text/html` получает `no-cache, no-store, must-revalidate` при любом
  статусе и ПОВЕРХ заголовка ручки (как в 0.x): HTML защищён от эвристического кеша Safari, а документ второго пути с
  маркером `sdg-retry` не оседает в кеше как страница без маркера. Ручку, которую открывают переходом по ссылке
  (скачивание файла), это тоже касается.
- **Какой путь — по шаблонам опций.** Литеральный путь; `**` — любое число сегментов (`/api/**` совпадает и с `/api`);
  `*` или `:name` — ровно один сегмент, `*` внутри сегмента (`/files/*.js`) — любые символы, кроме `/`. Побеждает самый
  конкретный шаблон, как у `routeRules` (`/api/**` и `/_nuxt/**` сильнее `/**`, литерал сильнее шаблона); при равной
  конкретности — опция, перечисленная позже: `htmlPaths` < `immutablePaths` < `apiPaths` < `serviceWorkerPath`. Правила —
  `src/runtime/cache-policy.ts`.

**`x-app-build-id`** стоит на каждом ответе — рендерера, API, статики и ошибок. Его кладёт хук `request` в
`event.res.headers` и `event.res.errHeaders`: h3 v2 сливает их в ответ любой ручки и при этом пересобирает `Response`
ручки в изменяемый. Без этого заголовки у `Response` из `fetch()` и `Response.redirect()` (неизменяемые) поставить было
бы нельзя; запись в неизменяемый ответ в любом случае не бросает, он уходит без заголовков модуля.

Правила `routeRules` проекта с `headers`, которые Nitro v3 применяет после ручки, перекрывают заголовок ручки и без
модуля. Это поведение Nitro, а не модуля: если на путь ручки есть такое правило с `cache-control`, побеждает правило.

## Разработка

```bash
bun install
bun run dev:prepare    # генерит .nuxt/ и dist stub
bun run dev            # playground на localhost:3000
bun run test           # unit (vitest + happy-dom) и e2e (сборка фикстур Nuxt; второй путь — в настоящем Chromium)
bun run prepack        # билд dist/ через @nuxt/module-builder; dist/ коммитится вместе с правкой src/ (CI сверяет)
bun run test:types     # vue-tsc: модуль и playground
bun run lint
```

Сервер playground и фикстур — Nitro v3: `nitro` (точная версия, RC выходят с датой в патче) лежит в `devDependencies`
корня (его видят фикстуры без своего `package.json`) и в `dependencies` playground, а `nitroLegacy: false` в их
`nuxt.config.ts` проверяет, что модуль не опирается на слой совместимости с Nitro v2. Обработчики фикстур импортируют
`defineEventHandler` из `nuxt/server`. Unit-тесты серверных плагинов берут настоящий `nuxt/server`: заглушены только
`nitro` и виртуальные модули конфига (`vitest.config.ts`).

Браузерные e2e (`test/e2e/origin-fallback-spa.test.ts`, `test/e2e/stopped-load-spa.test.ts`) идут через Playwright
(`playwright-core` 1.65.1 → Chromium 159). Браузер ставится один раз: `bunx playwright-core install chromium` (в CI — шаг
workflow). Общий кэш `PLAYWRIGHT_BROWSERS_PATH` в lane может держать ревизию соседнего проекта: тогда ставить в свой
каталог — `PLAYWRIGHT_BROWSERS_PATH=$PWD/.tmp/pw-browsers bunx playwright-core install chromium` и тот же
`PLAYWRIGHT_BROWSERS_PATH` у `bun run test`.

## License

MIT
