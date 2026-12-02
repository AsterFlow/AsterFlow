import type { PluginHookTable } from './hooks'
import type { ExtensionFn, OptionalDependency, PluginMixin, PluginProps, Resolver } from './plugin'

/*
 * Option types of the `Plugin` controller (and of `Mixin`). They live outside
 * `types/plugin.ts` so the public export list of the package does not grow.
 */

/** Reference to a plugin by name (a `Plugin` or any object with a `name`). */
export interface PluginRef {
  /** Name of the referenced plugin. */
  name: string
}

/**
 * Options of `Plugin.create()`.
 *
 * @typeParam Path - Plugin name (literal).
 */
export interface PluginCreateOptions<Path extends string> {
  /** Plugin name. */
  name: Path
  /** `false` keeps the context out of the flattened `plugins` object (default `true`). */
  flatten?: boolean
}

/**
 * Options of `Plugin.optionalDependency()`.
 *
 * @typeParam K - Config keys.
 */
export interface OptionalDependencyOptions<K extends string> {
  /** Config keys required when the depended-on plugin is not registered. */
  requiresWhenAbsent: readonly K[]
}

/** Everything declared by the steps of a `Plugin` builder. */
export interface PluginDefinition<Props extends PluginProps> {
  /** Defaults of `.config()`. */
  readonly config: Partial<Props['config']>
  /** Hooks grouped by event. */
  readonly hooks: PluginHookTable<Props>
  /** `decorate()`/`derive()` values, in declaration order. */
  readonly resolvers: readonly Resolver[]
  /** Mixins of the plugin. */
  readonly mixins: readonly PluginMixin[]
  /** Optional dependencies. */
  readonly dependencies: readonly OptionalDependency[]
  /** `.extends()` function, if any. */
  readonly extension: ExtensionFn<Props> | undefined
  /** `false`: the context stays outside the flattened `plugins` object. */
  readonly flatten: boolean
}

/** Minimal view of a resolved plugin checked by `PluginConfigError.check`. */
export interface CheckablePlugin {
  /** Plugin name. */
  name: string
  /** Resolved context (config + decorate + derive) of the plugin. */
  context: object
  /** Optional dependencies declared by the plugin. */
  dependencies?: readonly OptionalDependency[]
}
