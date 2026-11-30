/*
 * Заглушка `nitro` для unit-теста серверного плагина (`src/runtime/server/plugin.ts`, подключена через vitest.config.ts):
 * настоящий `nitro` тянет виртуальные модули сборки сервера. Настоящая `definePlugin` — тождество (она только даёт типы),
 * так что плагин отдаётся как сам setup-колбэк и тест вызывает его как обычную функцию.
 */

export function definePlugin(plugin: unknown): unknown {
  return plugin
}
