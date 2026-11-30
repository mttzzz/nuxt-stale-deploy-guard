import { defineEventHandler } from 'nuxt/server'

/* Своя Response со своим Cache-Control (образец голоса: private, immutable). */
export default defineEventHandler(
  () =>
    new Response('{"ok":true}', {
      headers: { 'content-type': 'application/json', 'cache-control': 'private, max-age=31536000, immutable' },
    }),
)
