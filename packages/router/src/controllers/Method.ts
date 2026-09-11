import type { Runtime } from '@asterflow/adapter'
import type { AnyAsterflow } from 'asterflow'
import type { Responders } from '@asterflow/response'
import type { DefaultMethodProps, MethodBuilderOptions, MethodCallProps, MethodConstructorOptions, MethodHandler, MethodKeys, MethodProps } from '../types/method'
import type { MiddlewareOutput } from '../types/mindleware'
import type { AnySchema } from '../types/schema'
import type { MergeProps } from '../types/utils'
import type { Middleware } from './Middleware'

export interface MethodConstructor {
  new <
    Responder extends Responders,
    const Path extends string = string,
    const Drive extends Runtime = Runtime,
    const MethodKey extends MethodKeys = MethodKeys,
    const Schema extends AnySchema = AnySchema,
    const Middlewares extends readonly Middleware<Responder, Schema, string, Record<string, unknown>>[] = [],
    const Context = MiddlewareOutput<Middlewares>,
    const Instance extends AnyAsterflow = AnyAsterflow,
    const Handler extends MethodHandler<Path, Drive, Responder, Schema, Middlewares, Context, Instance, {}> = MethodHandler<Path, Drive, Responder, Schema, Middlewares, Context, Instance, {}>,
  >(
    method: MethodKey,
    options: MethodConstructorOptions<MethodCallProps<Responder, Path, Drive, MethodKey, Schema, Middlewares, Context, Instance, {}, Handler>>
  ): Method<MethodCallProps<Responder, Path, Drive, MethodKey, Schema, Middlewares, Context, Instance, {}, Handler>>

  /** Convenience constants for `new Method(Method.POST, {...})` / `Method.create(Method.POST)` - a plain `'post'` string works just as well. */
  readonly ALL: 'all'
  readonly GET: 'get'
  readonly POST: 'post'
  readonly PUT: 'put'
  readonly DELETE: 'delete'
  readonly OPTIONS: 'options'
  readonly HEAD: 'head'
  readonly PATCH: 'patch'

  create: typeof MethodClass.create

  readonly prototype: MethodClass<any>
}

/**
 * `handler`'s field type: a concrete `MethodHandler<...>` once finished, or
 * - while `Handler` is `undefined` (pending) - the terminal chain call
 * itself, `<H extends MethodHandler<...>>(fn: H) => Method<..., H>`.
 *
 * That terminal call is also the one place a pending route stops being a
 * `MethodClass` (the wide, still-chainable builder type) and becomes a
 * `Method` (the narrow, finished type, see below) - the moment `.use(...)`,
 * `.schema(...)`, `.extend(...)` and any plugin-added builder method
 * (`.multipart(...)`, ...) fall out of scope.
 */
export type MethodHandlerSlot<Props extends MethodProps> = Props['handler'] extends undefined
  ? <H extends MethodHandler<Props['path'], Props['drive'], Props['responder'], Props['schema'], Props['middlewares'], Props['context'], Props['instance'], Props['requestExt']>>(
      fn: H
    ) => Method<MergeProps<Props, { handler: H }>>
  : Props['handler']

export class MethodClass<
  const Props extends MethodProps = DefaultMethodProps
>{
  /** Convenience constants for `new Method(Method.POST, {...})` / `Method.create(Method.POST)` - a plain `'post'` string works just as well. */
  static readonly ALL: 'all' = 'all'
  static readonly GET: 'get' = 'get'
  static readonly POST: 'post' = 'post'
  static readonly PUT: 'put' = 'put'
  static readonly DELETE: 'delete' = 'delete'
  static readonly OPTIONS: 'options' = 'options'
  static readonly HEAD: 'head' = 'head'
  static readonly PATCH: 'patch' = 'patch'

  path: Props['path']
  param?: Props['path']
  method: Props['methodKey']

  name?: string

  /**
   * Builder-only chain method for `Method.create(...)` - sets the route's
   * validation schema and re-types `this` around it, e.g.
   * `Method.create(Method.POST).schema(z.object({...})).handler(...)`.
   *
   * Implemented as a real prototype method rather than a plain field so
   * `MethodClass` can offer it as a *call* while pending. Calling it assigns
   * the schema straight onto `this.schema`, an own property that shadows
   * this very method for the rest of this instance's life - from then on
   * `route.schema` reads back as plain data again (what `core`'s request
   * pipeline and `new Method(...)`'s direct `options.schema` both expect).
   * A route that never calls it still has `route.schema` resolve to this
   * function via the prototype chain - `core/controllers/Asterflow.ts`'s
   * `runHandler` guards against that explicitly (`typeof === 'function'`)
   * before treating it as data.
   */
  schema<const S extends AnySchema>(
    schema: S
  ): MethodClass<MergeProps<Props, { schema: S }>> {
    (this as unknown as { schema: unknown }).schema = schema
    return this as unknown as MethodClass<MergeProps<Props, { schema: S }>>
  }

  /**
   * Builder-only chain method for `Method.create(...)` - sets the route's
   * middleware chain and re-types `this` around its accumulated `context`,
   * e.g. `Method.create(Method.GET).use([requireAuth]).handler(...)`.
   *
   * Same shadowing mechanics as `schema` above - see its doc for why a
   * route that never calls `.use(...)` still needs the `typeof` guard in
   * `Asterflow.runHandler`, and why this can't just be a plain field.
   */
  use<const M extends readonly Middleware<Props['responder'], Props['schema'], string, Record<string, unknown>>[]>(
    middlewares: M
  ): MethodClass<MergeProps<Props, { middlewares: M, context: MiddlewareOutput<M> }>> {
    (this as unknown as { use: unknown }).use = middlewares
    return this as unknown as MethodClass<MergeProps<Props, { middlewares: M, context: MiddlewareOutput<M> }>>
  }

  /**
   * While pending (`Handler` is `undefined`), this field's runtime value is
   * a self-replacing closure: calling it with the real handler assigns that
   * function back onto `handler` and returns `this`. Lexically bound to
   * `this`, so it still works detached from `route` (as `Asterflow`'s
   * `runHandler` does). Throws if called with anything but a function.
   */
  handler: MethodHandlerSlot<Props>

  /** Plugin registrations from `extend` (e.g. multipart's `.multipart(schema)`), read back via `route.extensions.multipart`. */
  readonly extensions: Record<string, unknown> = {}

  constructor (method: Props['methodKey'], options: MethodConstructorOptions<Props>) {
    this.path = (options.path ?? options.param) as Props['path']
    this.method = method
    this.name = options.name

    // Only claim the `schema`/`use` own-property slot when a value was
    // actually given - leaving it unset (rather than assigning `undefined`)
    // is what keeps the `schema`/`use` prototype methods above reachable
    // for `Method.create(...)`'s builder chain. `new Method(...)`'s direct,
    // always-synchronous `options.schema`/`options.use` land here too, and
    // immediately shadow them - there's no pending phase to chain into.
    if (options.schema !== undefined) (this as unknown as { schema: unknown }).schema = options.schema
    if (options.use !== undefined) (this as unknown as { use: unknown }).use = options.use

    // `options.handler` is `undefined` only from `Method.create(...)` below (cast past the type checker there).
    this.handler = (options.handler ?? ((fn: unknown) => {
      if (typeof fn !== 'function') {
        throw new TypeError('This route was built with Method.create(...) but never finished with a terminal .handler(...) call before being used.')
      }
      (this as unknown as { handler: unknown }).handler = fn
      return this
    })) as unknown as MethodHandlerSlot<Props>
  }

  /**
   * Defers `handler` to a terminal `.handler(fn)` call so plugins can chain
   * `request` extensions first, e.g.
   * `Method.create(Method.POST).multipart({...}).handler(...)`. Returns a
   * real `Method`, not a separate class.
   *
   * `options` is optional - every one of its fields already is - so a route
   * with nothing but a method and a deferred handler can skip it entirely:
   * `Method.create(Method.GET).handler(...)`. `use`/`schema` are
   * deliberately absent from `options` here (see `MethodBuilderOptions`) -
   * set them through the `.use(...)`/`.schema(...)` chain methods instead,
   * so they read back as typed calls rather than an options bag.
   *
   * Static, not folded into the constructor: a constructor shares one set
   * of type-parameter defaults, and the default that infers an eager inline
   * handler's parameters isn't the one that correctly types a pending
   * route's `handler` field - verified empirically. Only a method can give
   * each its own.
   *
   * Returns the wide `MethodClass<Props>` (not the narrow `Method<Props>`)
   * so `.use(...)`, `.schema(...)`, `.extend(...)` and plugin-added builder
   * methods stay chainable right up until `.handler(...)` finalizes the
   * route.
   *
   * Plugins add their own chain method via `declare module '@asterflow/router'
   * { interface MethodClass<...> { theirMethod(...): MethodClass<...> } }` plus a
   * real `MethodClass.prototype.theirMethod = ...` implementation calling
   * `extend`.
   */
  static create<
    Responder extends Responders,
    const Path extends string = string,
    const Drive extends Runtime = Runtime,
    const MethodKey extends MethodKeys = MethodKeys,
    const Schema extends AnySchema = AnySchema,
    const Middlewares extends readonly Middleware<Responder, Schema, string, Record<string, unknown>>[] = [],
  >(
    method: MethodKey,
    options: MethodBuilderOptions<MethodCallProps<Responder, Path, Drive, MethodKey, Schema, Middlewares, MiddlewareOutput<Middlewares>, AnyAsterflow, {}, undefined>> = {}
  ): MethodClass<MethodCallProps<Responder, Path, Drive, MethodKey, Schema, Middlewares, MiddlewareOutput<Middlewares>, AnyAsterflow, {}, undefined>> {
    return new MethodClass(method, {
      ...options,
      handler: undefined
    } as unknown as MethodConstructorOptions<any>)
  }

  /**
   * Primitive every plugin's chain method calls. `typeFragment` only drives
   * inference of `E`, never read at runtime; `runtimeData` merges into
   * `this.extensions`. Returns the wide `MethodClass<Props>` so further
   * builder methods (another plugin, `.use(...)`, `.schema(...)`, the
   * terminal `.handler(...)`) stay reachable - once `.handler(...)` has run,
   * `.extend(...)` (and anything plugins built on it) is out of scope on
   * the resulting `Method<Props>`, same as `.use(...)`/`.schema(...)`.
   */
  extend<E extends Record<string, unknown>>(
    _typeFragment: E,
    runtimeData?: Record<string, unknown>
  ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & E }>> {
    if (runtimeData) Object.assign(this.extensions, runtimeData)
    return this as unknown as MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & E }>>
  }
}

/**
 * The finished, "shipped" view of a route - what `.handler(...)` and
 * `new Method(...)` (which never has a pending phase) return. Deliberately
 * narrower than `MethodClass<Props>`: it drops `.use(...)`, `.schema(...)`,
 * `.extend(...)` and any plugin-declared builder method (e.g. multipart's
 * `.multipart(...)`) so a finished route can't have its schema or
 * middlewares swapped out from under a handler whose `middleware`/`schema`
 * argument types were already resolved against the old ones.
 *
 * The underlying object is still a real `MethodClass` instance at runtime -
 * `instanceof Method` still holds, `route.schema`/`route.use` are still
 * read directly by `core`'s request pipeline - this is a compile-time-only
 * restriction, the same soft-enforcement spirit as `handler`'s
 * self-replacing pending slot above.
 */
export type Method<Props extends MethodProps = DefaultMethodProps> = {
  path: Props['path']
  param?: Props['path']
  method: Props['methodKey']
  name?: string
  schema?: Props['schema']
  use?: Props['middlewares']
  handler: Props['handler']
  readonly extensions: Record<string, unknown>
}

export const Method: MethodConstructor = MethodClass as unknown as MethodConstructor
