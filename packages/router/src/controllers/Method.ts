// Route builder: `new Method({ path }).type(Method.POST).use(...).schema(...).handler(...)`.
// The state lives under a symbol (invisible to autocomplete); core and plugins read it
// through `RouteInspector.inspect(route)`. `Props` travels in a phantom symbol key.
import {
  METHODS,
  type DefaultMethodProps,
  type FlattenUse,
  type MethodConstructor,
  type MethodHandler,
  type MethodKeys,
  type MethodOptions,
  type MethodProps,
  type NormalizeMethods,
  type UseInput
} from '../types/method'
import type { RouteProps } from '../types/inspect'
import type { AnySchema } from '../types/schema'
import type { MergeProps } from '../types/utils'
import { stripRouteGroups } from '../utils/path'
import { LegacyForm } from './LegacyForm'
import { MiddlewareList } from './MiddlewareList'
import { RouteState } from './RouteState'
import { SchemaValidator } from './SchemaValidator'

/**
 * Route builder behind `Method`. Immutable: every step returns a new route, so a shared
 * base can be branched without changing the routes already built from it.
 */
export class MethodClass<const Props extends MethodProps = DefaultMethodProps> {
  static readonly ALL = 'all'
  static readonly GET = 'get'
  static readonly POST = 'post'
  static readonly PUT = 'put'
  static readonly DELETE = 'delete'
  static readonly OPTIONS = 'options'
  static readonly HEAD = 'head'
  static readonly PATCH = 'patch'

  static {
    LegacyForm.removedFactories(this, 'Method', ['create'], '`Method.type(\'post\').schema(...).handler(fn)` or `new Method({ path: \'/users\' })`')
  }

  /** Static entry: `Method.type(Method.POST)`; without `.type()` the verb is `GET`. */
  static type<const K extends MethodKeys | readonly MethodKeys[]>(key: K) {
    return new MethodClass().type(key)
  }

  /** `true` for the routes of any copy of this package (an ESM app may load a CommonJS plugin). */
  static [Symbol.hasInstance](value: unknown): boolean {
    return this === MethodClass ? RouteState.route(value) !== undefined : Function.prototype[Symbol.hasInstance].call(this, value)
  }

  /** Type only: carries `Props` to the core. Does not exist at runtime. */
  declare readonly [RouteProps]: Props

  /**
   * @param options - Path, name, verbs, middlewares and schema (all optional).
   * @throws {TypeError} For the 2.x form `new Method('post', { path, handler })`.
   */
  constructor(options?: MethodOptions)
  constructor(...args: [options?: MethodOptions]) {
    LegacyForm.checkMethod(args)
    const options = args[0] ?? {}
    const { path = '', name, methods = ['get'], schema, query, params } = options
    if (schema !== undefined) SchemaValidator.kind(schema)
    if (query !== undefined) SchemaValidator.kind(query)
    if (params !== undefined) SchemaValidator.kind(params)
    // Route groups (`(protected)`) are organizational: they never go into the URL.
    RouteState.setRoute(this, {
      path: stripRouteGroups(path),
      name,
      methods: MethodClass.#verbs(methods),
      middlewares: MiddlewareList.option('new Method({ use })', options),
      extensions: {},
      handler: undefined,
      schema,
      query,
      params
    })
  }

  /** Sets the HTTP verbs: one or an array. */
  type<const K extends MethodKeys | readonly MethodKeys[]>(key: K): MethodClass<MergeProps<Props, { methods: NormalizeMethods<K> }>>
  type(key: MethodKeys | readonly MethodKeys[]): unknown {
    return RouteState.derive(this, { methods: MethodClass.#verbs(key) })
  }

  /**
   * Accumulates middlewares: `.use(mw)`, `.use([a, b])`, `.use(a, b)` and chained calls.
   *
   * @throws {TypeError} For a value that is not a middleware.
   */
  use<const M extends readonly UseInput[]>(...middlewares: M): MethodClass<MergeProps<Props, { middlewares: [...Props['middlewares'], ...FlattenUse<M>] }>>
  use(...middlewares: UseInput[]): unknown {
    return RouteState.derive(this, { middlewares: [...RouteState.route(this)!.middlewares, ...MiddlewareList.of('Method.use(...)', middlewares)] })
  }

  /**
   * Validates the body: the handler receives the parsed value as `schema`, and an
   * invalid body is answered with 422 before it runs.
   *
   * @param schema - zod 3, zod 4 or kfg (`c`) schema.
   * @throws {TypeError} When the schema is none of them.
   */
  schema<const S extends AnySchema>(schema: S): MethodClass<MergeProps<Props, { schema: S }>>
  schema(schema: AnySchema): unknown {
    SchemaValidator.kind(schema)
    return RouteState.derive(this, { schema })
  }

  /**
   * Validates the query string: the handler receives the parsed value as `query`, and an
   * invalid query is answered with 422 before it runs.
   *
   * @param query - zod 3, zod 4 or kfg (`c`) schema.
   * @throws {TypeError} When the schema is none of them.
   */
  query<const Q extends AnySchema>(query: Q): MethodClass<MergeProps<Props, { query: Q }>>
  query(query: AnySchema): unknown {
    SchemaValidator.kind(query)
    return RouteState.derive(this, { query })
  }

  /**
   * Validates the path params: the handler receives the parsed value as `params`, and invalid
   * params are answered with 422 before it runs. Works with `@asterflow/fs` routes whose path
   * comes from the filename.
   *
   * @param params - zod 3, zod 4 or kfg (`c`) schema.
   * @throws {TypeError} When the schema is none of them.
   */
  params<const P extends AnySchema>(params: P): MethodClass<MergeProps<Props, { params: P }>>
  params(params: AnySchema): unknown {
    SchemaValidator.kind(params)
    return RouteState.derive(this, { params })
  }

  /** Closes the chain: returns the finalized view, without the builders. */
  handler<const H extends MethodHandler<Props>>(fn: H): Method<MergeProps<Props, { handler: H }>>
  handler(fn: (...args: never[]) => unknown): unknown {
    if (typeof fn !== 'function') throw new TypeError('Method.handler(...) expects a function.')
    return RouteState.derive(this, { handler: fn })
  }

  /** Validated verb list: a misspelled verb would register a route nobody can reach. */
  static #verbs(key: MethodKeys | readonly MethodKeys[]): MethodKeys[] {
    const verbs = [key].flat() as MethodKeys[]
    const invalid = verbs.find((verb) => !METHODS.includes(verb))
    if (verbs.length === 0 || invalid !== undefined) {
      throw new TypeError(`Unknown HTTP verb ${JSON.stringify(invalid)}: use ${METHODS.map((verb) => `'${verb}'`).join(', ')}`)
    }
    return verbs
  }
}

/**
 * Finalized view (return of `.handler()`): no named member; only the
 * phantom key with the `Props`. Same module as `const Method` (value+type merge).
 */
export type Method<Props extends MethodProps = DefaultMethodProps> = Pick<MethodClass<Props>, typeof RouteProps>

export const Method: MethodConstructor = MethodClass
