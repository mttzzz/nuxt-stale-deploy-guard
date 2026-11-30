import { defineEventHandler } from 'nuxt/server'

/* Свой Cache-Control через event.res.headers — так ставит заголовок большинство ручек (гейт файлов ai.pushka.biz). */
export default defineEventHandler((event) => {
  event.res.headers.set('cache-control', 'private, max-age=60')
  return { ok: true }
})
