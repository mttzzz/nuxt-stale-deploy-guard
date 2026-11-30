import { defineEventHandler } from 'nuxt/server'

/* Без своего Cache-Control: политика модуля — no-store под /api. */
export default defineEventHandler(() => ({ ok: true }))
