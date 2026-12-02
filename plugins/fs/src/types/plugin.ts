import type { AnyRouter } from '@asterflow/router'
import type { PluginLogger } from '@asterflow/plugin'

/** Configuration of `fsRoutingPlugin`: `path` for dynamic loading (dev) or `routes` for a static manifest. */
export interface FsRoutingConfig {
  /** Pre-generated routes (static manifest). */
  routes?: readonly unknown[]
  /** Directory of the routes loaded dynamically via `import()`. */
  path?: string
}

declare global {
  /** Routes registered by the generated manifest (`asterflow generate`), read by the plugin when there are no `routes`. */
  var __ASTERFLOW_ROUTES__: readonly AnyRouter[] | undefined
}

/** App surface used by `FsRoutingRuntime`: the `registerRoutes` extension of the plugin. */
export interface FsRoutingInstance {
  /** Registers the given route list (invalid entries are skipped with a warning). */
  registerRoutes(routes: readonly unknown[]): void
}

/**
 * The `beforeInitialize` args read by `FsRoutingRuntime.register`.
 * Structural so it does not depend on the plugin definition.
 */
export interface FsRoutingSetupArgs {
  /** The app being initialized, with the plugin extension. */
  instance: FsRoutingInstance
  /** fs-routing plugin context (config + decorations). */
  context: FsRoutingConfig
  /** Logger of the fs-routing plugin. */
  logger: PluginLogger
}
