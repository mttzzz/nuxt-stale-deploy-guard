import { defineEventHandler } from 'nuxt/server'

/* Response.redirect — ещё один Response с неизменяемыми заголовками. */
export default defineEventHandler(() => Response.redirect('http://example.com/', 302))
