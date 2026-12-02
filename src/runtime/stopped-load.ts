/*
 * ES5-хелпер inline-скрипта «страница не загрузилась» (`dead-load.ts`, п. 9): наблюдение за ОСТАНОВЛЕННОЙ загрузкой.
 * Отдельный модуль по той же схеме, что и `load-scan.ts`: текст — СТРОКА в синтаксисе ES5, которую `buildDeadLoadScript`
 * вшивает в IIFE скрипта (в `window` ничего не торчит), а `dead-load.ts` без этого упирается в лимит `max-lines`. Из
 * замыкания хелпер берёт только `doc` и `win` (их объявляют хелперы inline-screen.ts), остальное получает аргументами.
 * Правила текста те же, что у остальных inline-скриптов: ES5, нельзя бэктики, `${`, `</script`, `<!--` и
 * комментарии — они здесь, выше.
 *
 * Зачем (Sentry KP-MODMB-COM-1N, 02.12.2026). Edge 158 открыл карточку в фоновой вкладке: HTML и все ресурсы пришли за
 * 0,25 с, приложение так и не стартовало, через 1 ч 52 мин человек переключился на вкладку — мёртвая страница, а
 * watchdog прислал «сбой при старте» без единой ошибки. Загрузку документа оборвали (кнопка «Стоп», Esc,
 * `window.stop()`, браузер или расширение) после inline-скрипта, но до запуска entry: парсер прерван, `readyState` сразу
 * `complete` (событие `readystatechange` приходит), а `DOMContentLoaded` не приходит никогда — deferred
 * `<script type="module">` entry не исполнится, хотя файл уже загружен. В Chromium 156–159 остановка посреди разбора даёт
 * только `complete`, остановка документа, который ждал модули, — `interactive`, затем `complete`.
 *
 * `watchStoppedLoad(enabled, isVisible, onStoppedVisible)`:
 *   - `DOMContentLoaded` слушает всегда: `domContentLoaded()` нужен отчёту watchdog'а (`LoadTimeoutDetail`);
 *   - при `enabled` (не SSR-документ) — признак остановки: `readystatechange` с `complete` без `DOMContentLoaded` перед
 *     ним; на нём ничего не делает, а зовёт `onStoppedVisible()` в момент, когда вкладка СТАНОВИТСЯ видимой
 *     (`visibilitychange` при `isVisible()`, `pageshow` из bfcache). Не сразу: на видимой вкладке «Стоп» мог нажать
 *     сам человек — такая вкладка повторится, когда он уйдёт с неё и вернётся;
 *   - уходящий документ — не остановленный: навигация, начатая из страницы (`location.href = …`), в Chromium обрывает
 *     загрузку старого документа СРАЗУ — тот получает `beforeunload`, затем `readystatechange` с `complete` без
 *     `DOMContentLoaded` и живёт до прихода нового документа. Поэтому `beforeunload` и `pagehide` помечают документ
 *     уходящим (ни признака, ни вызова), а `pageshow` из bfcache пометку снимает;
 *   - `unwatch()` снимает слушатели остановки (не `DOMContentLoaded`): после `mounted()` и после повтора работающее
 *     приложение их не несёт.
 * Сам повтор (`location.replace` с `sdg-retry=stopped`, правила «не повторять») решает `dead-load.ts`.
 */

/** ES5-хелпер наблюдения за остановленной загрузкой: вшивается в IIFE `dead-load.ts` после хелперов inline-экрана. */
export const STOPPED_LOAD_HELPERS = String.raw`  function watchStoppedLoad(enabled, isVisible, onStoppedVisible) {
    var domContentLoaded = false;
    var stopped = false;
    var leaving = false;

    function onDomContentLoaded() {
      domContentLoaded = true;
    }

    function onReadyStateChange() {
      if (!domContentLoaded && !leaving && String(doc.readyState) === 'complete') {
        stopped = true;
      }
    }

    function onVisibility() {
      if (stopped && !leaving && isVisible()) {
        onStoppedVisible();
      }
    }

    function onLeave() {
      leaving = true;
    }

    function onPageShow(event) {
      if (event && event.persisted) {
        leaving = false;
        onVisibility();
      }
    }

    try {
      doc.addEventListener('DOMContentLoaded', onDomContentLoaded);
      if (enabled) {
        doc.addEventListener('readystatechange', onReadyStateChange);
        doc.addEventListener('visibilitychange', onVisibility);
        win.addEventListener('beforeunload', onLeave);
        win.addEventListener('pagehide', onLeave);
        win.addEventListener('pageshow', onPageShow);
      }
    } catch (e) {}

    return {
      domContentLoaded: function () {
        return domContentLoaded;
      },
      unwatch: function () {
        try {
          doc.removeEventListener('readystatechange', onReadyStateChange);
          doc.removeEventListener('visibilitychange', onVisibility);
          win.removeEventListener('beforeunload', onLeave);
          win.removeEventListener('pagehide', onLeave);
          win.removeEventListener('pageshow', onPageShow);
        } catch (e) {}
      }
    };
  }
`
