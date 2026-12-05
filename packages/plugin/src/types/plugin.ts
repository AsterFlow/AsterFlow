import type { MergeProps, Prettify } from '@asterflow/router'
import type { AnyAsterflow } from 'asterflow'
/* Type-only references to the classes (erased at runtime): this layer describes their instances. */
import type { Plugin } from '../controllers/Plugin'
import type { ResolvedPlugin } from '../controllers/ResolvedPlugin'
import type { Mixin } from '../mixin/Mixin'
import type { HookArgs, HookEvent, PluginHookTable } from './hooks'
import type { AnyClass } from './mixin'

/** Single definition that types a plugin; every builder step replaces only the field it changes. */
export interface PluginProps {
  /** Plugin name. */
  path: string
  /** Type of the AsterFlow app the plugin applies to. */
  instance: AnyAsterflow
  /** Config with defaults (`.config()`). */
  config: Record<string, unknown>
  /** Static context values (`.decorate()`). */
  decorate: Record<string, unknown>
  /** Derived context values (`.derive()`). */
  derive: Record<string, unknown>
  /** Extension applied to the app (`.extends()`). */
  extension: Record<string, unknown>
}

/** `Runtime` from `@asterflow/request` (type only). */
export type { Runtime } from '@asterflow/request'
/** `AsterRequest<Runtime>` (any runtime), the type of `HookArgs['request']`. */
export type { AnyAsterRequest } from '@asterflow/request'

/** Initial props of `Plugin.create()`: everything empty. */
export interface DefaultPluginProps extends PluginProps {
  /** No config. */
  config: {}
  /** No static values. */
  decorate: {}
  /** No derived values. */
  derive: {}
  /** No app extension. */
  extension: {}
}

/** Flattened `MergeProps`: hovering a plugin shows the final object. */
export type PatchProps<Props, Patch> = Prettify<MergeProps<Props, Patch>>

/** Any plugin, whatever its `Props`. */
export type AnyPlugin = Plugin<PluginProps>
/** Any resolved plugin, whatever its `Props`. */
export type AnyResolvedPlugin = ResolvedPlugin<PluginProps>

/** Plugin logger: a child of the core logger named after the plugin (`asterflow:<name>`). */
export type PluginLogger = AnyAsterflow['logger']

/** Materialized plugin context: config + decorate + derive. */
export type PluginContext<Props extends PluginProps> = Prettify<Props['config'] & Props['decorate'] & Props['derive']>

/** `Props` of the plugin `P`. */
export type InferPluginProps<P> = P extends Plugin<infer Props> ? Props : never
/** App extension (`.extends()`) declared by the plugin `P`. */
export type InferPluginExtension<P> = P extends Plugin<infer Props> ? Props['extension'] : {}
/** Context (config + decorate + derive) of the plugin `P`. */
export type InferPluginContext<P> = P extends Plugin<infer Props> ? PluginContext<Props> : {}

/**
 * Args of the `E` hooks of the plugin `P`, for handlers declared outside the builder chain.
 *
 * @example
 * ```ts
 * function onRequest(args: PluginHookArgs<typeof plugin, 'onRequest'>) {}
 * ```
 */
export type PluginHookArgs<P, E extends HookEvent> = HookArgs<InferPluginProps<P>, E>

/** Config keys without default, declared by `.requires<{...}>()`. */
export type InferRequiredConfig<P> = P extends Plugin<infer Props>
  ? Props extends { required: infer R extends object } ? R : {}
  : {}

/**
 * Context type of each plugin by name, for `app.plugin('name')` without
 * importing the plugin. Plugins declare it by augmentation:
 * `declare module '@asterflow/plugin' { interface PluginRegistry { cookie: CookieConfig } }`.
 */
export interface PluginRegistry {}

/** Keys of `.requires<R>()` read from the `Props` (`{}` without `requires`). */
export type InferRequiredProps<Props> = Props extends { required: infer R extends object } ? R : {}

/** Dependency declared by `Plugin.optionalDependency()`. */
export interface OptionalDependency {
  /** Name of the plugin this one optionally depends on. */
  plugin: string
  /** Config keys required when `plugin` is not registered. */
  requiresWhenAbsent: readonly string[]
}

/**
 * Config accepted by `app.use(plugin, config)`: keys with a default in
 * `.config()` are optional; keys from `.requires()` are mandatory.
 */
export type InferConfigArgument<P> = P extends Plugin<infer Props> ? Prettify<Partial<Props['config']> & InferRequiredConfig<P>> : never

/** Config args of `app.use()`: mandatory only when the plugin has `.requires()`. */
export type UseConfigArgs<P> = {} extends InferRequiredConfig<P>
  ? [config?: InferConfigArgument<P>]
  : [config: InferConfigArgument<P>]

/**
 * Bivariant callback (the standard TS trick for event handlers): without it,
 * `Plugin<{ config: { roles: Role[] } }>` would not be assignable to the base
 * `Plugin<PluginProps>` and `app.use(plugin)` would lose each plugin's context.
 */
export type BivariantCallback<Args extends unknown[], Result> = {
  bivarianceHack(...args: Args): Result
}['bivarianceHack']

/**
 * The single args object received by a `.extends()` function.
 *
 * @typeParam Props - Plugin definition.
 */
export interface ExtensionArgs<Props extends PluginProps> {
  /** The AsterFlow `instance` the plugin is registered in. */
  instance: Props['instance']
  /** Context of the plugin (decorate/derive values are filled on `listen()`). */
  context: PluginContext<Props>
  /** Logger of the plugin. */
  logger: PluginLogger
}

/** `.extends()` function: receives `{ instance, context, logger }` and returns the extension. */
export type ExtensionFn<Props extends PluginProps> = BivariantCallback<[args: ExtensionArgs<Props>], Props['extension']>

/** Schema of the `PluginState` declared by `.state<S>()` (`Record<string, unknown>` when undeclared). */
export type InferStateProps<Props> = Props extends { state: infer S extends object } ? S : Record<string, unknown>

/** Resolves part of the plugin context on `listen()`; the result is merged into the context. */
export type Resolver = BivariantCallback<[context: Record<string, unknown>], Record<string, unknown> | Promise<Record<string, unknown>>>

/** Plugin mixin entry: a `Mixin` or a class decorated with `@Mixin.target()`. */
export type PluginMixin = Mixin | AnyClass

/** Options of `Plugin.build()`. */
export interface PluginBuildOptions<Props extends PluginProps> {
  /** User config merged over the defaults of `.config()`. */
  config?: Partial<Props['config']>
  /** Logger handed to the hooks (the core passes `app.logger.child(plugin.name)`). */
  logger: PluginLogger
}

/** Everything a `ResolvedPlugin` is built from (produced by `Plugin.build()`). */
export interface ResolvedPluginInit<Props extends PluginProps> extends PluginDefinition<Props> {
  /** Plugin name. */
  readonly name: Props['path']
  /** The `Plugin` being registered: tells one plugin used twice from two plugins with one name. */
  readonly source: object
  /** Plugin logger. */
  readonly logger: PluginLogger
}

/** Optional (`?`) keys of `T`, as strings. */
export type OptionalKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? K : never }[keyof T] & string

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

/**
 * One stored value of a `PluginState` (boxed so a stored `undefined` is told
 * apart from an absent key).
 *
 * @typeParam V - Value type.
 */
export interface PluginStateEntry<V> {
  /** The stored value. */
  readonly value: V
}

/**
 * Backing storage of a `PluginState<S>`: one optional entry per schema key, so
 * `store[key]` is typed `PluginStateEntry<S[K]> | undefined` for every key `K`.
 *
 * @typeParam S - State schema.
 */
export type PluginStateStore<S extends object> = { [K in keyof S]?: PluginStateEntry<S[K]> }
