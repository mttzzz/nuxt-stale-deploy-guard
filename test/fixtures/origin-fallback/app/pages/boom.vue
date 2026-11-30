<script lang="ts">
/* Обычный (не setup) блок исполняется при ЗАГРУЗКЕ модуля маршрута: чанк приходит целиком, а модуль падает при
   исполнении — как shiki в Safari 17.5 (`.bytes is not a function`). Импорт для Vite — сбой `vite:preloadError`, но
   не сбой загрузки: чанк на месте, перезагрузка и пробы build-id ничего не лечат. */
const runtime = globalThis as unknown as { sdgMissing: { bytes: () => Uint8Array } }
runtime.sdgMissing.bytes()

export default {}
</script>

<template>
  <div data-testid="boom">никогда не отрисуется</div>
</template>
