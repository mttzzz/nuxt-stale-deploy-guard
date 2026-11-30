import { defineEventHandler } from 'nuxt/server'

/* Ответ чужого сервера как есть: заголовки у Response из fetch() неизменяемы. Сервер отдаёт свой Cache-Control. */
export default defineEventHandler(() => fetch(`http://127.0.0.1:${process.env.UPSTREAM_PORT}/own`))
