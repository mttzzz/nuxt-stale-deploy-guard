import { defineEventHandler } from 'nuxt/server'

export default defineEventHandler(() => ({ secret: 'maybe' }))
