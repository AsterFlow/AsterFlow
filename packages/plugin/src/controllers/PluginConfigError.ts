import type { CheckablePlugin } from '../types/pluginOptions'

/** Invalid plugin setup: a missing required key, a repeated name or a member that already exists on the app. */
export class PluginConfigError extends Error {
  /**
   * @param message - Error message.
   */
  constructor(message: string) {
    super(message)
    this.name = 'PluginConfigError'
  }

  /**
   * Checks the optional dependencies of every plugin.
   *
   * @internal
   * @param plugins - Resolved plugins of the app.
   * @throws {PluginConfigError} When a dependency is absent and a `requiresWhenAbsent` key is `undefined`.
   */
  static check(plugins: readonly CheckablePlugin[]): void {
    const names = new Set(plugins.map((plugin) => plugin.name))
    for (const plugin of plugins) {
      for (const dependency of plugin.dependencies ?? []) {
        if (names.has(dependency.plugin)) continue
        const context: Readonly<Record<string, unknown>> = { ...plugin.context }
        const missing = dependency.requiresWhenAbsent.filter((key) => context[key] === undefined)
        if (missing.length > 0) {
          throw new PluginConfigError(`Plugin "${plugin.name}" requires ${missing.map((key) => `"${key}"`).join(', ')} when plugin "${dependency.plugin}" is not registered`)
        }
      }
    }
  }
}
