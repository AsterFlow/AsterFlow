import { CallbackInfo } from './CallbackInfo'
import { FrameworkClasses } from './FrameworkClasses'
import type { InferPluginContext, PluginRef } from '../types/plugin'
import type { AnyClass, ArgsOf, ContextSource, DecoratedMethod, FrameworkClassName, InjectAt, InjectResult, MethodName, MixinFn, MixinOperation, MixinOptions, ReturnOf } from '../types/mixin'

const DEFAULT_PRIORITY = 1000

/**
 * Operations recorded by the stage 3 decorators, keyed by the decorator
 * metadata object (`Symbol.metadata`) of the mixin class being decorated.
 */
const OPERATIONS = new WeakMap<object, MixinOperation[]>()
/**
 * Marks a `Mixin` and points a class decorated with `@Mixin.target()` at its `Mixin`.
 * `Symbol.for`, not `instanceof`: an ESM app accepts the mixins of a CommonJS plugin,
 * which come from another copy of this package.
 */
const MIXIN: unique symbol = Symbol.for('asterflow.mixin')
/**
 * Symbol set on a compiled class, pointing at the `ClassRegistry` (the app)
 * that compiled it. `Symbol.for` survives duplicated copies of the package.
 */
const REGISTRY: unique symbol = Symbol.for('asterflow.mixin.registry')

// Runtimes without a native `Symbol.metadata` (esbuild uses the same fallback).
;(Symbol as { metadata?: symbol }).metadata ??= Symbol.for('Symbol.metadata')

/**
 * Operations recorded so far for one decorated mixin class.
 *
 * @param metadata - Decorator metadata object of the class.
 * @returns The (mutable) operation list of that class.
 */
function operationsOf(metadata: object): MixinOperation[] {
  let operations = OPERATIONS.get(metadata)
  if (!operations) {
    operations = []
    OPERATIONS.set(metadata, operations)
  }
  return operations
}

/**
 * Narrows a value to the registry view stored under `Mixin.REGISTRY`.
 *
 * @param value - Value read from a compiled class.
 * @returns `true` when `value` exposes a `context(owner)` method.
 */
function isContextSource(value: unknown): value is ContextSource {
  return typeof value === 'object' && value !== null && 'context' in value && typeof value.context === 'function'
}

/**
 * Erases the typed signature of a mixin callback for storage.
 *
 * The operation list is heterogeneous (one entry per method of the target), so
 * it can only keep `MixinFn`; the typed signature was already checked at the
 * public API (`overwrite`/`around`/`inject`). This is the single, documented
 * cast of the class.
 *
 * @typeParam A - Parameters of the callback.
 * @param fn - Typed callback.
 * @returns The same function seen as `MixinFn`.
 */
function erase<A extends unknown[]>(fn: (this: never, ...args: A) => unknown): MixinFn {
  return fn as MixinFn
}

/**
 * @param property - Property added by an accessor.
 * @param field - Field it mirrors.
 * @throws {TypeError} When the accessor would call itself.
 */
function assertAccessor(property: string, field: string): void {
  if (!field || field === property) throw new TypeError(`Mixin accessor "${property}" needs the name of the field it mirrors, different from its own: accessor('${property}', '<field>')`)
}

/**
 * Rewrite of a framework class, applied **per app** (see `ClassRegistry`).
 *
 * Programmatic API:
 * ```ts
 * Mixin.into(AsterResponse)
 *   .inject('json', 'before', (info) => { info.args[0] = normalize(info.args[0]) })
 *   .around('send', function (proceed, ...args) { return proceed(...args) })
 *   .overwrite('status', function (code) { ... })
 *   .add({ pretty() { ... } })
 * ```
 *
 * Decorators (stage 3):
 * ```ts
 * @Mixin.target(AsterResponse)
 * class PrettyJson extends Mixin.of(AsterResponse) {
 *   @Mixin.inject('json', 'before') beforeJson(info: CallbackInfo) {}
 *   @Mixin.around('send') wrap(proceed: Function, ...args: unknown[]) { return proceed(...args) }
 *   @Mixin.overwrite() status(code: number) { return this }
 *   @Mixin.accessor('context') accessor ctx: unknown
 *   pretty() {} // no decorator => new method
 * }
 * ```
 *
 * @typeParam T - Instance type of the target class.
 */
export class Mixin<T extends object = object> {
  /** @internal */
  readonly [MIXIN]: Mixin = this as unknown as Mixin
  /** Recorded operations, in declaration order. */
  readonly operations: MixinOperation[] = []
  /** Priority among the mixins of the same target. */
  readonly priority: number
  /** Name used in error messages. */
  readonly name: string
  /** See `MixinOptions.once`. */
  readonly once: boolean
  /** @internal Shared name of `target`, when it is a request or response class. */
  readonly targetName: FrameworkClassName | undefined

  /**
   * @param target - Class rewritten by this mixin.
   * @param options - Mixin options.
   */
  constructor(readonly target: AnyClass<T>, options: MixinOptions = {}) {
    this.priority = options.priority ?? DEFAULT_PRIORITY
    this.name = options.name ?? `${target.name}Mixin`
    this.once = options.once ?? false
    this.targetName = FrameworkClasses.nameOf(target)
  }

  /**
   * Starts a programmatic mixin of `target`.
   *
   * @typeParam T - Instance type of the target.
   * @param target - Class to rewrite.
   * @param options - Mixin options.
   * @returns A new, empty mixin.
   */
  static into<T extends object>(target: AnyClass<T>, options?: MixinOptions): Mixin<T> {
    return new Mixin(target, options)
  }

  /**
   * Replaces the whole method (use `around` to call the original).
   *
   * @param method - Method name.
   * @param fn - Replacement, called with the target as `this`.
   * @returns This mixin.
   */
  overwrite<M extends MethodName<T>>(method: M, fn: (this: T, ...args: ArgsOf<T, M>) => ReturnOf<T, M>): this {
    this.operations.push({ kind: 'overwrite', method, fn: erase(fn) })
    return this
  }

  /**
   * Wraps the method: `proceed(...args)` calls the next layer (or the original).
   *
   * @param method - Method name.
   * @param fn - Wrapper receiving `proceed` and the call arguments.
   * @returns This mixin.
   */
  around<M extends MethodName<T>>(
    method: M,
    fn: (this: T, proceed: (...args: ArgsOf<T, M>) => ReturnOf<T, M>, ...args: ArgsOf<T, M>) => ReturnOf<T, M>
  ): this {
    this.operations.push({ kind: 'around', method, fn: erase(fn) })
    return this
  }

  /**
   * Runs before (may change the arguments or cancel) or after (may replace the
   * return value) the method. The callback may only be async when the method returns
   * a promise: it is awaited before the method (or the next callback) runs. On a
   * synchronous method an async callback is an error (thrown by `after`, logged and rejected by
   * `before`); use `around` there.
   *
   * @param method - Method name.
   * @param at - Injection point.
   * @param fn - Callback receiving the `CallbackInfo` of the call.
   * @returns This mixin.
   */
  inject<M extends MethodName<T>>(
    method: M,
    at: InjectAt,
    fn: (this: T, info: CallbackInfo<ArgsOf<T, M>, Awaited<ReturnOf<T, M>>>) => InjectResult<ReturnOf<T, M>>
  ): this {
    this.operations.push({ kind: 'inject', method, at, fn: erase(fn) })
    return this
  }

  /**
   * Exposes `field` (TS `private`/`protected` included) under another name on the
   * target. It cannot reach `#private` fields.
   *
   * @param property - Property added to the target.
   * @param field - Instance field mirrored (a different name).
   * @returns This mixin.
   * @throws {TypeError} When `field` is missing or equal to `property`: the accessor would call itself.
   */
  accessor(property: string, field: string): this {
    assertAccessor(property, field)
    this.operations.push({ kind: 'accessor', property, field })
    return this
  }

  /**
   * Adds new methods/fields. A name that already exists on the target throws
   * on compile (use `overwrite`).
   *
   * @param members - Members to add (their property descriptors are copied).
   * @returns This mixin.
   */
  add(members: Record<string | symbol, unknown>): this {
    for (const property of Reflect.ownKeys(members)) {
      const descriptor = Object.getOwnPropertyDescriptor(members, property)
      if (descriptor) this.operations.push({ kind: 'add', property, descriptor })
    }
    return this
  }

  /**
   * @param value - Any value.
   * @returns `true` when `value` is a `Mixin` or a class decorated with `@Mixin.target()`.
   */
  static is(value: unknown): value is Mixin | AnyClass {
    return (typeof value === 'object' || typeof value === 'function') && value !== null && MIXIN in value
  }

  /**
   * Normalizes a `Mixin` or a decorated class into a `Mixin`.
   *
   * @param value - Mixin or decorated class.
   * @returns The mixin.
   * @throws {TypeError} When `value` is a class without `@Mixin.target()`.
   */
  static from(value: Mixin | AnyClass): Mixin {
    if (MIXIN in value) return value[MIXIN] as Mixin
    throw new TypeError(`"${value.name}" is not a mixin: decorate it with @Mixin.target(<Class>)`)
  }

  /** Symbol of a compiled class that points at the `ClassRegistry` (the app) that compiled it. */
  static readonly REGISTRY: typeof REGISTRY = REGISTRY

  /**
   * Resolved context (config + decorate + derive) of `plugin` in the app that
   * owns `self` (an instance created by `app.classes.get(...)` or upgraded by
   * `upgrade()`). Use it inside a mixin method: `Mixin.context(this, cookiePlugin)`.
   * Before `listen()` only the config exists (no `derive`).
   *
   * @typeParam P - Plugin reference.
   * @param self - Instance of a compiled class.
   * @param plugin - Plugin (or plugin name) whose context is read.
   * @returns The context, or `undefined` when `self` does not come from a
   * compiled class, the plugin is not registered in that app or the app did not
   * bind the registry (`ClassRegistry.bindContext`).
   */
  static context<P extends PluginRef>(self: object, plugin: P | string): InferPluginContext<P> | undefined {
    const ctor: unknown = self.constructor
    if (typeof ctor !== 'function' || !(REGISTRY in ctor)) return undefined
    const registry = ctor[REGISTRY]
    if (!isContextSource(registry)) return undefined
    // The registry resolves contexts by plugin name at runtime, so it can only
    // return `object`; the plugin reference `P` is what types it. This cast is
    // the documented contract of `Mixin.context()`.
    return registry.context(typeof plugin === 'string' ? plugin : plugin.name) as InferPluginContext<P> | undefined
  }

  /**
   * Typed base for mixin classes: `this` inside the methods is the target instance.
   *
   * @typeParam C - Target class.
   * @param target - Target class.
   * @returns An empty class named after the target, typed as producing `InstanceType<C>`.
   */
  static of<C extends AnyClass>(target: C): new () => InstanceType<C> {
    // Empty class named after the target (readable stack traces); only the types come from the target.
    const name = `${target.name}Mixin`
    // Explicit constructor: JSC does not mark the implicit one as called (function coverage).
    // The class is never instantiated as the target: it only lends its type to `extends`,
    // and the decorator copies its members onto the compiled target. Hence the cast.
    return { [name]: class { constructor() {} } }[name] as new () => InstanceType<C>
  }

  /**
   * Class decorator: turns the decorated class into a `Mixin` of `target`.
   * Members without a decorator become `add` operations (new methods).
   *
   * @typeParam T - Instance type of the target.
   * @param target - Class to rewrite.
   * @param options - Mixin options.
   * @returns The class decorator.
   */
  static target<T extends object>(target: AnyClass<T>, options: MixinOptions = {}): (cls: AnyClass, context: ClassDecoratorContext) => void {
    return function mixinTarget(cls: AnyClass, context: ClassDecoratorContext): void {
      const mixin = new Mixin(target, { name: String(context.name ?? cls.name), ...options })
      const ops = operationsOf(context.metadata)
      mixin.operations.push(...ops)

      const claimed = new Set(ops.map(Mixin.#memberOf))
      for (const property of Reflect.ownKeys(cls.prototype)) {
        if (property === 'constructor' || claimed.has(property)) continue
        const descriptor = Object.getOwnPropertyDescriptor(cls.prototype, property)
        if (descriptor) mixin.operations.push({ kind: 'add', property, descriptor })
      }
      Object.defineProperty(cls, MIXIN, { value: mixin })
    }
  }

  /**
   * `@Mixin.overwrite()` replaces the method with the same name;
   * `@Mixin.overwrite('other')` picks the target method.
   *
   * @param method - Target method (defaults to the decorated member name).
   * @returns The method decorator.
   */
  static overwrite(method?: string): (fn: DecoratedMethod, context: ClassMethodDecoratorContext) => void {
    return function mixinOverwrite(fn: DecoratedMethod, context: ClassMethodDecoratorContext): void {
      operationsOf(context.metadata).push({ kind: 'overwrite', method: method ?? String(context.name), fn: erase(fn), member: context.name })
    }
  }

  /**
   * `@Mixin.around('method')` wraps `method`; the decorated member receives `proceed` first.
   *
   * @param method - Target method.
   * @returns The method decorator.
   */
  static around(method: string): (fn: DecoratedMethod, context: ClassMethodDecoratorContext) => void {
    return function mixinAround(fn: DecoratedMethod, context: ClassMethodDecoratorContext): void {
      operationsOf(context.metadata).push({ kind: 'around', method, fn: erase(fn), member: context.name })
    }
  }

  /**
   * `@Mixin.inject('method', at)` runs the decorated member before or after `method`.
   *
   * @param method - Target method.
   * @param at - Injection point.
   * @returns The method decorator.
   */
  static inject(method: string, at: InjectAt): (fn: DecoratedMethod, context: ClassMethodDecoratorContext) => void {
    return function mixinInject(fn: DecoratedMethod, context: ClassMethodDecoratorContext): void {
      operationsOf(context.metadata).push({ kind: 'inject', method, at, fn: erase(fn), member: context.name })
    }
  }

  /**
   * On an `accessor` or a getter: mirrors `field` of the target under the member name.
   *
   * @param field - Target field (a name other than the decorated member).
   * @returns The accessor/getter decorator.
   * @throws {TypeError} When `field` is the decorated member name: the accessor would call itself.
   */
  static accessor(field: string): (value: unknown, context: ClassAccessorDecoratorContext | ClassGetterDecoratorContext) => void {
    return function mixinAccessor(_value: unknown, context: ClassAccessorDecoratorContext | ClassGetterDecoratorContext): void {
      const property = String(context.name)
      assertAccessor(property, field)
      operationsOf(context.metadata).push({ kind: 'accessor', property, field, member: context.name })
    }
  }

  /**
   * @param operation - A recorded operation.
   * @returns The mixin-class member that declared it.
   */
  static #memberOf(operation: MixinOperation): PropertyKey | undefined {
    return operation.member
  }
}
