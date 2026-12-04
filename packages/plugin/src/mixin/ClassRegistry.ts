import { CallbackInfo } from './CallbackInfo'
import { FrameworkClasses } from './FrameworkClasses'
import { Mixin } from './Mixin'
import { isThenable } from '../utils'
import type { AnyClass, ContextResolver, MixinOperation, RegisteredMixin as Registered, RegisteredOperation as Op, RegistryFn as Fn, RegistryStage } from '../types/mixin'

/** Raised when mixins conflict or target a missing member (registering after `lock()` raises `MixinPhaseError`).
 *
 * @internal
 */
export class MixinConflictError extends Error {
  // `name` is assigned in the constructor without declaring the field: a class field (even
  // without an initializer) becomes a synthetic function that `bun --coverage` attributes to
  // the next line (`export class ClassRegistry`, `DA:..,0`) and counts as never called.
  /**
   * @param message - Error message.
   * @param options - Standard error options (`cause`).
   */
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MixinConflictError'
  }
}

/**
 * Raised when a plugin or a mixin is registered after the first `listen()`: call `use()`
 * before it. Conflicts between mixins raise `MixinConflictError` instead.
 */
export class MixinPhaseError extends Error {
  // `name` is assigned in the constructor for the same reason as `MixinConflictError`.
  /**
   * @param message - Error message.
   * @param options - Standard error options (`cause`).
   */
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MixinPhaseError'
  }
}

/**
 * @param value - Any value.
 * @returns `true` when `value` is callable.
 */
function isRegistryFn(value: unknown): value is Fn {
  return typeof value === 'function'
}

/**
 * @param value - Any value.
 * @returns `true` when `value` is a function, i.e. a possible class.
 */
function isClass(value: unknown): value is AnyClass {
  return typeof value === 'function'
}

/**
 * Narrows a target class to a concrete, variadic constructor that can be extended.
 *
 * A compiled class only forwards its arguments to `super(...)`: they come from
 * whoever constructs the target, so they match its real signature. An abstract
 * target is fine too: the compiled subclass is only instantiated where the
 * target itself would be (through a concrete subclass or `classes.get()`).
 *
 * @param base - Target class (possibly abstract).
 * @returns `true` for any function (every class).
 */
function isExtendable(base: AnyClass): base is AnyClass & (new (...args: unknown[]) => object) {
  return typeof base === 'function'
}

/**
 * Mixin registry **of one app**. Every app has its own: the same `AsterResponse`
 * can be rewritten in one app and stay untouched in another.
 *
 * - `register()` accepts mixins until `lock()`; afterwards it throws.
 * - `get(Base)` returns the effective class: `Base` itself when no mixin reaches
 *   it (zero cost) or a compiled subclass (compiled once, cached).
 * - `upgrade(...objects)` swaps the prototype of objects that already exist (app, driver, loggers).
 */
export class ClassRegistry {
  readonly #mixins: Registered[]
  readonly #compiled: WeakMap<AnyClass, AnyClass>
  readonly #outputs: WeakSet<AnyClass>
  #stage: RegistryStage
  #resolveContext: ContextResolver | undefined

  // Fields are initialized in the constructor for the same reason as `MixinConflictError`
  // (field initializers also become a synthetic function with no hits on the class line).
  constructor() {
    this.#mixins = []
    this.#compiled = new WeakMap()
    this.#outputs = new WeakSet()
    this.#stage = 'open'
    this.#resolveContext = undefined
  }

  /**
   * Binds the registry to its app. The core calls this in the app constructor;
   * `Mixin.context()` reads it.
   *
   * @param resolve - Returns the context of the plugin with the given name.
   */
  bindContext(resolve: ContextResolver): void {
    this.#resolveContext = resolve
  }

  /**
   * @param owner - Plugin name.
   * @returns The context of plugin `owner` in this app (see `bindContext`).
   */
  context(owner: string): object | undefined {
    return this.#resolveContext?.(owner)
  }

  /** `true` once `lock()` compiled every target. */
  get locked(): boolean {
    return this.#stage === 'locked'
  }

  /** Number of registered mixins. */
  get size(): number {
    return this.#mixins.length
  }

  /**
   * Registers a mixin.
   *
   * @param value - Mixin or class decorated with `@Mixin.target()`.
   * @param owner - Name of the plugin that owns it.
   * @throws {MixinPhaseError} After `lock()`.
   */
  register(value: Mixin | AnyClass, owner: string): void {
    if (this.#stage !== 'open') throw new MixinPhaseError(`Cannot register mixin from "${owner}": mixins are compiled on listen(); call use() before listen()`)
    const mixin = Mixin.from(value)
    const target = FrameworkClasses.resolve(mixin)
    // `once`: the same mixin (same plugin used with two configs) registers only once, by
    // instance and also by (owner, name, target).
    if (mixin.once && this.#mixins.some((registered) => ClassRegistry.#same(registered, mixin, owner, target))) return
    this.#mixins.push({ mixin, owner, order: this.#mixins.length, target })
  }

  /**
   * Refuses new mixins and compiles every target now, so conflicts surface on `listen()`.
   * No-op once locked; after a conflict, calling it again reports the conflict again.
   *
   * @throws {MixinConflictError} On conflicting mixins.
   */
  lock(): void {
    if (this.locked) return
    this.#stage = 'compiling'
    for (const { target } of this.#mixins) this.get(target)
    this.#stage = 'locked'
  }

  /**
   * Effective class of `target` in this app.
   *
   * @typeParam C - The target class. Constrained to `object` rather than
   * `AnyClass` on purpose: it keeps the generics of the class in inference
   * (a constructor constraint would collapse them).
   * @param target - Framework class.
   * @returns `target` itself, or its compiled subclass.
   * @throws {TypeError} When `target` is not a class.
   */
  get<C extends object>(target: C): C {
    if (!isClass(target)) throw new TypeError('ClassRegistry.get() expects a class')
    const cached = this.#compiled.get(target)
    if (cached) return ClassRegistry.#asClass(target, cached)
    if (this.#outputs.has(target)) return target
    const applicable = this.#mixins.filter((mixin) => target === mixin.target || target.prototype instanceof mixin.target)
    const effective = applicable.length === 0 ? target : this.#compile(target, applicable)
    this.#compiled.set(target, effective)
    this.#outputs.add(effective)
    return ClassRegistry.#asClass(target, effective)
  }

  /**
   * Inserts the compiled subclass into the prototype chain of existing objects.
   * Intermediate objects (e.g. the `adapters.node` singleton under the app
   * driver) are copied, never mutated. An object already upgraded stays as it is.
   *
   * @param objects - Objects created before the lock.
   */
  upgrade(...objects: object[]): void {
    if (this.#mixins.length === 0) return
    for (const object of objects) {
      const chain: object[] = []
      let proto = Reflect.getPrototypeOf(object)
      while (proto && !Object.hasOwn(proto, 'constructor')) {
        chain.push(proto)
        proto = Reflect.getPrototypeOf(proto)
      }
      const base: unknown = proto ? Reflect.get(proto, 'constructor') : undefined
      if (!isClass(base)) continue
      const effective = this.get(base)
      if (effective === base) continue

      let parent: object = effective.prototype
      for (const layer of chain.reverse()) parent = Object.create(parent, Object.getOwnPropertyDescriptors(layer))
      Object.setPrototypeOf(object, parent)
    }
  }

  /**
   * Returns a class stored in the cache as the caller's class type.
   *
   * The cache holds `AnyClass` values, but every entry for `target` is either
   * `target` itself or a subclass compiled from it (`class extends target`),
   * so it is a `C`. TS cannot track that per-key relation in a `WeakMap`.
   *
   * @typeParam C - The requested class type.
   * @param _target - The requested class (anchors `C`).
   * @param value - `target` or its compiled subclass.
   * @returns `value` typed as `C`.
   */
  static #asClass<C extends object>(_target: C, value: AnyClass): C {
    return value as C
  }

  /**
   * Compiles the subclass of `base` with every applicable mixin.
   *
   * @param base - Target class.
   * @param registered - Mixins that reach `base`.
   * @returns The compiled subclass.
   * @throws {MixinConflictError} On conflicts or missing members.
   */
  #compile(base: AnyClass, registered: Registered[]): AnyClass {
    // Stable: priority desc, then registration order.
    const sorted = [...registered].sort(ClassRegistry.#byPriority)
    const ops = sorted.flatMap(ClassRegistry.#annotate)

    if (!isExtendable(base)) throw new TypeError(`Cannot compile mixins for ${String(base)}: not a class`)
    const Parent = base
    // Explicit constructor: the implicit one becomes a synthetic function that
    // `bun --coverage` attributes to the `export class ClassRegistry` line.
    const Compiled = class extends Parent {
      constructor(...args: unknown[]) { super(...args) }
    }
    Object.defineProperty(Compiled, 'name', { value: base.name })
    // Binds the class to the registry (the app) for `Mixin.context(this, plugin)`.
    Object.defineProperty(Compiled, Mixin.REGISTRY, { value: this })
    const proto: object = Compiled.prototype

    // 1. overwrite: one winner per method.
    const overwrites = new Map<string, Op<'overwrite'>>()
    for (const op of ClassRegistry.#ofKind(ops, 'overwrite')) {
      ClassRegistry.#method(proto, base, op)
      const previous = overwrites.get(op.method)
      if (previous?.priority === op.priority) {
        throw new MixinConflictError(`${base.name}.${op.method}() is overwritten by "${previous.owner}" and "${op.owner}" with the same priority (${op.priority})`)
      }
      if (!previous) overwrites.set(op.method, op)
    }
    for (const op of overwrites.values()) Reflect.set(proto, op.method, op.fn)

    // 2. around: lowest priority innermost, highest outermost.
    for (const op of ClassRegistry.#ofKind(ops, 'around').reverse()) {
      Reflect.set(proto, op.method, ClassRegistry.#around(ClassRegistry.#method(proto, base, op), op.fn))
    }

    // 3. inject: before (priority desc) and after (priority asc) per method.
    // No `Map.groupBy`: the package supports Node 20.
    const injects = new Map<string, Op<'inject'>[]>()
    for (const op of ClassRegistry.#ofKind(ops, 'inject')) injects.set(op.method, [...injects.get(op.method) ?? [], op])
    for (const [name, list] of injects) {
      const original = ClassRegistry.#method(proto, base, { method: name, owner: list[0]?.owner ?? '' })
      const before = list.filter(ClassRegistry.#isBefore).map(ClassRegistry.#fnOf)
      const after = list.filter(ClassRegistry.#isAfter).map(ClassRegistry.#fnOf).reverse()
      Reflect.set(proto, name, ClassRegistry.#inject(name, original, before, after, ClassRegistry.#isAsync(overwrites.get(name)?.fn ?? Reflect.get(base.prototype, name))))
    }

    // 4. accessor and 5. add.
    for (const op of ClassRegistry.#ofKind(ops, 'accessor')) {
      if (op.property in proto) {
        throw new MixinConflictError(`Mixin from "${op.owner}" adds the accessor ${base.name}.${op.property}, which already exists (choose another name)`)
      }
      Object.defineProperty(proto, op.property, ClassRegistry.#accessor(op.field))
    }
    for (const op of ClassRegistry.#ofKind(ops, 'add')) {
      if (op.property in proto) {
        throw new MixinConflictError(`Mixin from "${op.owner}" adds ${base.name}.${String(op.property)}, which already exists (use overwrite)`)
      }
      Object.defineProperty(proto, op.property, op.descriptor)
    }

    return Compiled
  }

  /**
   * @param a - Registered mixin.
   * @param b - Registered mixin.
   * @returns Sort order: priority desc, then registration order.
   */
  static #byPriority(a: Registered, b: Registered): number {
    return b.mixin.priority - a.mixin.priority || a.order - b.order
  }

  /**
   * @param registered - Registered mixin.
   * @returns Its operations annotated with owner and priority.
   */
  static #annotate({ mixin, owner }: Registered): (MixinOperation & { owner: string, priority: number })[] {
    return mixin.operations.map(function annotateOperation(op) {
      return { ...op, owner, priority: mixin.priority }
    })
  }

  /**
   * @typeParam K - Operation kind.
   * @param ops - Annotated operations.
   * @param kind - Kind to keep.
   * @returns The operations of kind `kind`.
   */
  static #ofKind<K extends MixinOperation['kind']>(ops: (MixinOperation & { owner: string, priority: number })[], kind: K): Op<K>[] {
    return ops.filter(function isKind(op): op is Op<K> {
      return op.kind === kind
    })
  }

  /**
   * @param op - Inject operation.
   * @returns `true` for `before` injections.
   */
  static #isBefore(op: Op<'inject'>): boolean {
    return op.at === 'before'
  }

  /**
   * @param op - Inject operation.
   * @returns `true` for `after` injections.
   */
  static #isAfter(op: Op<'inject'>): boolean {
    return op.at === 'after'
  }

  /**
   * @param op - Inject operation.
   * @returns Its callback.
   */
  static #fnOf(op: Op<'inject'>): Fn {
    return op.fn
  }

  /**
   * Reads the current implementation of a method on the compiled prototype.
   *
   * @param proto - Compiled prototype.
   * @param base - Target class (error messages).
   * @param op - Method name and owner plugin.
   * @returns The current implementation.
   * @throws {MixinConflictError} When the method does not exist.
   */
  static #method(proto: object, base: AnyClass, op: { method: string, owner: string }): Fn {
    const current: unknown = Reflect.get(proto, op.method)
    if (!isRegistryFn(current)) {
      throw new MixinConflictError(`Mixin from "${op.owner}" targets ${base.name}.${op.method}(), which does not exist`)
    }
    return current
  }

  /**
   * Builds an `around` layer.
   *
   * @param inner - Next layer (or the original).
   * @param fn - Wrapper receiving `proceed` and the arguments.
   * @returns The wrapped method.
   */
  static #around(inner: Fn, fn: Fn): Fn {
    return function aroundLayer(this: unknown, ...args: unknown[]): unknown {
      const proceed = (...next: unknown[]): unknown => inner.apply(this, next)
      return fn.call(this, proceed, ...args)
    }
  }

  /**
   * @param field - Instance field mirrored.
   * @returns The property descriptor of an `accessor` operation.
   */
  static #accessor(field: string): PropertyDescriptor {
    return {
      configurable: true,
      get(this: Record<string, unknown>): unknown { return this[field] },
      set(this: Record<string, unknown>, value: unknown): void { this[field] = value }
    }
  }

  /**
   * @param registered - Already registered mixin.
   * @param mixin - Mixin being registered.
   * @param owner - Owner of `mixin`.
   * @param target - Class `mixin` rewrites in this app.
   * @returns `true` when both count as the same `once` mixin.
   */
  static #same(registered: Registered, mixin: Mixin, owner: string, target: AnyClass): boolean {
    if (registered.mixin === mixin) return true
    return registered.mixin.once && registered.owner === owner && registered.mixin.name === mixin.name && registered.target === target
  }

  /**
   * @param method - Method of the target class or its `overwrite`, without the `around` layers (they are plain functions).
   * @returns `true` when the method is declared `async`.
   */
  static #isAsync(method: unknown): boolean {
    return isRegistryFn(method) && method.constructor.name === 'AsyncFunction'
  }

  /**
   * Builds the method that runs the `inject` callbacks around `original`.
   *
   * @param name - Method name.
   * @param original - Current implementation.
   * @param before - `before` callbacks.
   * @param after - `after` callbacks.
   * @param isAsync - Whether the method is declared `async`.
   * @returns The injected method.
   */
  static #inject(name: string, original: Fn, before: Fn[], after: Fn[], isAsync: boolean): Fn {
    const method = { run: original, isAsync }
    return function injected(this: unknown, ...args: unknown[]): unknown {
      const info = new CallbackInfo(typeof this === 'object' && this !== null ? this : {}, name, args)
      return new InjectedCall(this, info, method, before, after).run()
    }
  }
}

/**
 * One call of a method with `inject` callbacks. It stays synchronous while nothing returns
 * a promise; from the first one on, every callback is awaited before the next step.
 */
class InjectedCall {
  /** Promise given to the caller once a `before` callback returned one. */
  #pending: Promise<unknown> | undefined = undefined

  /**
   * @param self - Instance the method was called on.
   * @param info - Call state.
   * @param method - Current implementation, shared by its calls. `isAsync` is also set once it returns a promise.
   * @param before - `before` callbacks.
   * @param after - `after` callbacks.
   */
  constructor(readonly self: unknown, readonly info: CallbackInfo, readonly method: { run: Fn, isAsync: boolean }, readonly before: readonly Fn[], readonly after: readonly Fn[]) {}

  /** @returns What the caller of the method receives. */
  run(): unknown {
    for (let index = 0; index < this.before.length; index++) {
      const returned = this.before[index]!.call(this.self, this.info)
      if (isThenable(returned)) return this.#pending = this.#resume(returned, index + 1)
      if (this.info.cancelled) return this.info.returnValue
    }
    const result = this.#original()
    if (this.after.length === 0) return result
    return isThenable(result) ? Promise.resolve(result).then((value) => this.#settleAsync(value)) : this.#settle(result)
  }

  /**
   * Continues after a `before` callback returned a promise.
   *
   * @param pending - The promise.
   * @param next - Index of the following callback.
   */
  async #resume(pending: PromiseLike<unknown>, next: number): Promise<unknown> {
    let result: unknown
    try {
      await pending
      for (let index = next; index < this.before.length && !this.info.cancelled; index++) await this.before[index]!.call(this.self, this.info)
      if (this.info.cancelled) return this.info.returnValue
      result = this.#original()
      if (!isThenable(result)) {
        this.method.isAsync = false
        throw this.#asyncOnSync('before')
      }
    } catch (err) {
      this.#report(err)
      throw err
    }
    return await this.#settleAsync(await result)
  }

  /**
   * Logs a failure the caller may never see: nobody awaits a synchronous method, and the
   * unhandled rejection would end the process. Who awaits still gets the rejection.
   *
   * @param err - Why the call failed.
   */
  #report(err: unknown): void {
    if (this.method.isAsync) return
    this.#pending?.catch(() => console.error(`An async inject(before) callback failed on ${this.#owner()}.${this.info.method}():`, err))
  }

  /**
   * Runs the `after` callbacks of a synchronous method.
   *
   * @param value - Value returned by the method.
   * @returns The value, possibly replaced by a callback.
   */
  #settle(value: unknown): unknown {
    this.info.returnValue = value
    for (const fn of this.after) {
      const returned = fn.call(this.self, this.info)
      if (!isThenable(returned)) continue
      // Its own failure is secondary to the error below.
      returned.then(undefined, () => {})
      throw this.#asyncOnSync('after')
    }
    return this.info.returnValue
  }

  /**
   * Runs the `after` callbacks of an async method, awaiting each one.
   *
   * @param value - Value the method resolved to.
   */
  async #settleAsync(value: unknown): Promise<unknown> {
    this.info.returnValue = value
    for (const fn of this.after) {
      const returned = fn.call(this.self, this.info)
      if (isThenable(returned)) await returned
    }
    return this.info.returnValue
  }

  #asyncOnSync(at: 'before' | 'after'): TypeError {
    return new TypeError(`An async inject(${at}) callback was used on ${this.#owner()}.${this.info.method}(), which is synchronous: make the callback synchronous or use around()`)
  }

  /** Runs the method and learns whether it returns a promise. */
  #original(): unknown {
    const result = this.method.run.apply(this.self, this.info.args)
    if (isThenable(result)) this.method.isAsync = true
    return result
  }

  #owner(): string {
    return (this.self as object | undefined)?.constructor.name ?? 'the target'
  }
}
