import { defineEventHandler } from 'nuxt/server'

/* `Response.redirect` отдаёт ответ с неизменяемыми заголовками: так выглядит и `return fetch(upstream)`. */
export default defineEventHandler(() => Response.redirect('http://example.com/', 302))
