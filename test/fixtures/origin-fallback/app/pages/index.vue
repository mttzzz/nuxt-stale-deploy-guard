<script setup lang="ts">
import { useRouter } from '#imports'

/* Переход программный (router.push): NuxtLink сам подгружал бы чанк маршрута, когда ссылка попала в экран, а тесту нужен
   маршрут с НЕподгруженным чанком. */
const router = useRouter()

function go(path: string) {
  void router.push(path)
}
</script>

<template>
  <main data-testid="root">
    <h1>origin-fallback fixture</h1>
    <button
      data-testid="go-about"
      @click="go('/about')"
    >
      about
    </button>
    <button
      data-testid="go-styled"
      @click="go('/styled')"
    >
      styled
    </button>
    <button
      data-testid="go-boom"
      @click="go('/boom')"
    >
      boom
    </button>
  </main>
</template>
