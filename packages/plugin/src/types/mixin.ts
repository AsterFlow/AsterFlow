import type { Mixin } from '../mixin/Mixin'

/**
 * Any class, abstract ones included.
 *
 * The parameters are `never[]`: a parameter list of `never` accepts every
 * constructor signature (parameters are contravariant), so no `any` is needed.
 *
 * @typeParam T - Instance type produced by the constructor.
 */
export type AnyClass<T extends object = object> = abstract new (...args: never[]) => T

/**
 * Names of the public methods of `T`. The `string & {}` member also admits
 * `protected`/`private` methods, which never appear in `keyof`.
 *
 * @typeParam T - Target instance type.
 */
export type MethodName<T> = { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T] & string | (string & {})

/** Untyped function stored in the operations of a mixin. */
export type MixinFn = (...args: unknown[]) => unknown
/** Any decorated method (contravariant `never[]` parameters accept every signature). */
export type DecoratedMethod = (...args: never[]) => unknown
/**
 * Arguments of method `M` of `T` (`unknown[]` when `M` is not a known method).
 *
 * @typeParam T - Target instance type.
 * @typeParam M - Method name.
 */
export type ArgsOf<T, M> = M extends keyof T ? T[M] extends (...args: infer A) => unknown ? A : unknown[] : unknown[]
/**
 * Return type of method `M` of `T` (`unknown` when `M` is not a known method).
 *
 * @typeParam T - Target instance type.
 * @typeParam M - Method name.
 */
export type ReturnOf<T, M> = M extends keyof T ? T[M] extends (...args: never[]) => infer R ? R : unknown : unknown

/**
 * What an `inject` callback may return for a method that returns `R`: a promise only when
 * the method itself returns one. An unknown method (`protected`, named by string) accepts both.
 *
 * @typeParam R - Return type of the target method.
 */
export type InjectResult<R> = unknown extends R ? void | Promise<void>
  : [Extract<R, PromiseLike<unknown>>] extends [never] ? void | undefined
    : void | Promise<void>

/** Injection point of an `inject`: before or after the original method. */
export type InjectAt = 'before' | 'after'

/** Options of a mixin (`Mixin.into(Target, options)` / `@Mixin.target(Target, options)`). */
export interface MixinOptions {
  /**
   * Order among mixins of the same target (default 1000). Higher priority wraps
   * outermost in `around`, runs first in `before` and last in `after`.
   */
  priority?: number
  /** Name used in error messages (default: the mixin class name or `<Target>Mixin`). */
  name?: string
  /**
   * Registers once per app: the same mixin (same instance) coming from another
   * `use()` (e.g. the same plugin with two configs) is ignored instead of
   * raising `MixinConflictError`. Two mixins also
   * count as the same when both have `once`, the same owner plugin, the same
   * `name` and the same target. Default `false` (a repeated registration conflicts).
   */
  once?: boolean
}

/** Operations of a mixin. `member` is the mixin-class member that declared it (decorators). */
export type MixinOperation = { member?: PropertyKey } & (
  /** Replaces method `method` with `fn`. */
  | { kind: 'overwrite', method: string, fn: MixinFn }
  /** Wraps `method`: `fn` receives the original and decides when to call it. */
  | { kind: 'around', method: string, fn: MixinFn }
  /** Runs `fn` before or after (`at`) `method`. */
  | { kind: 'inject', method: string, at: InjectAt, fn: MixinFn }
  /** Exposes instance field `field` as property `property`. */
  | { kind: 'accessor', property: string, field: string }
  /** Adds property `property` with `descriptor` to the target. */
  | { kind: 'add', property: string | symbol, descriptor: PropertyDescriptor }
)

/** Framework classes recognized across the ESM and CommonJS builds. */
export type FrameworkClassName = 'AsterRequest' | 'AsterResponse'

/** Function with a free `this`, used by `ClassRegistry` when compiling methods. */
export type RegistryFn = (this: unknown, ...args: unknown[]) => unknown
/**
 * Mixin registered in a `ClassRegistry`, with its owner plugin, registration order and
 * target (the class of this app, when the mixin comes from the other module format).
 * `Mixin` is a type-only reference (the class instance), erased at runtime.
 */
export type RegisteredMixin = { mixin: Mixin, owner: string, order: number, target: AnyClass }
/**
 * Operation of kind `K` annotated with the owner and the priority of its mixin.
 *
 * @typeParam K - Operation kind.
 */
export type RegisteredOperation<K extends MixinOperation['kind']> = Extract<MixinOperation, { kind: K }> & { owner: string, priority: number }

/** Resolves the context of plugin `owner` in the app that owns a `ClassRegistry`. */
export type ContextResolver = (owner: string) => object | undefined

/** Registry view stored on a compiled class under `Mixin.REGISTRY`. */
export interface ContextSource {
  /**
   * @param owner - Plugin name.
   * @returns The resolved plugin context, or `undefined`.
   */
  context(owner: string): object | undefined
}

/** Stage of a `MixinPhase`: accepting mixins, compiled, or applied to the existing instances. */
export type MixinPhaseStage = 'register' | 'locked' | 'upgraded'

/** Plugin view read by `MixinPhase.register()`. */
export interface MixinSource {
  /** Plugin name (owner of the mixins). */
  readonly name: string
  /** Mixins of the plugin. */
  readonly mixins: readonly (Mixin | AnyClass)[]
  /** The `Plugin` registered (see `ResolvedPluginInit.source`). */
  readonly source?: object
}

/** Instances created before the lock that `MixinPhase.upgrade()` moves to the compiled classes. */
export interface MixinTargets {
  /** The AsterFlow `instance` (same name as in the hook args). */
  instance: object
  /** The app driver (adapter). */
  driver: object
  /** The driver upgrade registry (`driver.upgrades`). */
  upgrades: object
  /** Loggers (app, driver and plugins); duplicates are upgraded once. */
  loggers: readonly object[]
}
