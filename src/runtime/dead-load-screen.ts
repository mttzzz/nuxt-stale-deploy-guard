/*
 * ES5-хелпер inline-скрипта «страница не загрузилась» (`dead-load.ts`): его оверлей — «Загружаем страницу…»
 * (`data-sdg-state="loading"`) и экран «Страница не загрузилась» (`failed`). Отдельный модуль по той же схеме, что и
 * `load-scan.ts`: текст — СТРОКА в синтаксисе ES5, которую `buildDeadLoadScript` вшивает в IIFE скрипта (в `window`
 * ничего не торчит), а `dead-load.ts` без этого упирается в лимит `max-lines`. Из замыкания хелпер берёт `win`, `CFG` и
 * построители оверлея из inline-screen.ts (`sdgTheme`, `sdgOverlay`, `sdgCard`, `sdgAdd`, `sdgTitle`, `sdgText`,
 * `sdgButton`, `sdgShow`). Правила текста те же, что у остальных inline-скриптов: ES5, нельзя бэктики, `${`,
 * `</script`, `<!--` и комментарии — они здесь, выше.
 *
 * `showDeadLoadScreen(state, previous)` убирает прежний оверлей (`previous`, если он ещё в DOM), рисует новый и
 * возвращает его. Корень несёт `data-sdg-dead-load` (пустое значение) и `data-sdg-state`; у `loading` — `role="status"`
 * и текст `CFG.texts.loading`, у `failed` — модальный диалог с заголовком, подсказкой и кнопкой «Обновить»
 * (`location.reload()`: маркер `sdg-retry` остаётся в адресе, одно нажатие = одна попытка), фокус — на кнопке.
 */

/** ES5-хелпер оверлея «страница не загрузилась»: вшивается в IIFE `dead-load.ts` после хелперов inline-экрана. */
export const DEAD_LOAD_SCREEN_HELPERS = String.raw`  function showDeadLoadScreen(state, previous) {
    if (previous && previous.parentNode) {
      previous.parentNode.removeChild(previous);
    }
    var theme = sdgTheme();
    var overlay = sdgOverlay(theme);
    overlay.setAttribute('data-sdg-dead-load', '');
    overlay.setAttribute('data-sdg-state', state);
    var card = sdgCard(overlay);
    var button = null;
    if (state === 'loading') {
      overlay.setAttribute('role', 'status');
      sdgAdd(card, 'p', 'margin:0;font-size:18px;line-height:1.4;font-weight:600;text-align:center', CFG.texts.loading);
    } else {
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'sdg-dead-load-title');
      sdgTitle(card, theme, CFG.texts.failedTitle).id = 'sdg-dead-load-title';
      sdgText(card, CFG.texts.failedAdvice);
      button = sdgButton(card, theme, CFG.texts.reload);
      button.onclick = function () {
        win.location.reload();
      };
    }
    sdgShow(overlay);
    if (button) {
      try {
        button.focus();
      } catch (e) {}
    }
    return overlay;
  }
`
