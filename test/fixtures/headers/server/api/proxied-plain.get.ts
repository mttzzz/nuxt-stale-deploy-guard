import { defineEventHandler } from 'nuxt/server'

/* То же, но сервер своего Cache-Control не ставит: на неизменяемый Response ложится политика модуля. */
export default defineEventHandler(() => fetch(`http://127.0.0.1:${process.env.UPSTREAM_PORT}/plain`))
