// Route builder: `new Method({ path }).type(Method.POST).use(...).schema(...).handler(...)`.
// The state lives under a symbol (invisible to autocomplete); core and plugins read it
// through `RouteInspector.inspect(route)`. `Props` travels in a phantom symbol key.
import type { Runtime } from '@asterflow/request'
import { BodyReadError, type AsterRequest } from '@asterflow/request'
import { HttpErrorBody } from '@asterflow/response'
import {
  METHODS,
  type DefaultMethodProps,
  type Finish,
  type FlattenUse,
  type MethodConstructor,
  type MethodHandler,
  type MethodKeys,
  type MethodOptions,
  type MethodProps,
  type MethodRunArgs,
  type NormalizeMethods,
  type OptionsProps,
  type UseInput
} from '../types/method'
import type { RouteDefinition, RouteProps } from '../types/inspect'
import type { AnySchema } from '../types/schema'
import type { MergeProps } from '../types/utils'
import { stripRouteGroups } from '../utils/path'
import { LegacyForm } from './LegacyForm'
import { MiddlewareList } from './MiddlewareList'
import { MiddlewareRunner } from './MiddlewareRunner'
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
    return new MethodClass<OptionsProps<{}>>().type(key)
  }

  /** `true` for the routes of any copy of this package (an ESM app may load a CommonJS plugin). */
  static [Symbol.hasInstance](value: unknown): boolean {
    return this === MethodClass ? RouteState.route(value) !== undefined : Function.prototype[Symbol.hasInstance].call(this, value)
  }

  /** Type only: carries `Props` to the core. Does not exist at runtime. */
  declare readonly [RouteProps]: Props

  /**
   * @param options - Same names as the steps of the chain, plus `path` and `name` (all optional).
   * @throws {TypeError} For the 2.x form `new Method('post', { path, handler })`.
   */
  constructor(options?: MethodOptions)
  constructor(...args: [options?: MethodOptions]) {
    LegacyForm.checkMethod(args)
    const options = args[0] ?? {}
    const { path = '', name, type = 'get', schema, query, params, handler } = options
    if (schema !== undefined) SchemaValidator.kind(schema)
    if (query !== undefined) SchemaValidator.kind(query)
    if (params !== undefined) SchemaValidator.kind(params)
    // Route groups (`(protected)`) are organizational: they never go into the URL.
    RouteState.setRoute(this, {
      path: stripRouteGroups(path),
      name,
      methods: MethodClass.#verbs(type),
      middlewares: MiddlewareList.option('new Method({ use })', options),
      extensions: {},
      handler: handler === undefined ? undefined : MethodClass.#callable(handler),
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
  handler<const H extends MethodHandler<Props>>(fn: H): Method<Finish<Props, H>>
  handler(fn: (...args: never[]) => unknown): unknown {
    return RouteState.derive(this, { handler: MethodClass.#callable(fn) })
  }

  /**
   * Runs a matched route: body, middlewares, `params`/`query`/body schemas and the handler.
   * The body is read before the middlewares: to refuse a request without reading it, use an `onRequest` hook.
   * With `extensions.rawBody` it is neither read nor validated, and stays intact in `request.getBodyStream()`.
   *
   * @param definition - Definition of the matched route.
   * @param args - App, request, response to fill and plugin contexts.
   * @returns What the handler returned, or the response of a middleware or schema that refused the request.
   * @throws {BodyReadError} When the body is too large, malformed, cut or too slow.
   */
  static async run(definition: RouteDefinition, { instance, request, response, plugins }: MethodRunArgs): Promise<unknown> {
    const handler: unknown = definition.handler
    if (typeof handler !== 'function') return

    const { middlewares, params, query } = definition
    const raw = definition.extensions.rawBody === true
    const schema = raw ? undefined : definition.schema
    // `@asterflow/multipart` consumes the body in `onRequest` and publishes it as `request.body`: it cannot be read again.
    const body = raw ? undefined : 'body' in request ? request.body : await MethodClass.#body(request, instance.logger)

    let context: Record<string, unknown> | undefined
    if (middlewares.length > 0) {
      const outcome = await MiddlewareRunner.run(definition, { request, response, body })
      if (outcome.response) return outcome.response
      context = outcome.context
    }

    // Without middlewares there is no context to spread: one literal, no copy.
    const args: Record<string, unknown> & Pick<MethodRunArgs, 'response'> = context === undefined
      ? { instance, request, response, schema: body, plugins }
      : { ...context, instance, request, response, schema: body, plugins }
    if (params && !MethodClass.#validate(args, 'params', params, MethodClass.#params(request))) return response
    if (query && !MethodClass.#validate(args, 'query', query, MethodClass.#query(request))) return response
    if (schema && !MethodClass.#validate(args, 'schema', schema, body)) return response
    return handler(Object.defineProperty(args, 'url', MethodClass.#url))
  }

  /**
   * Lazy `url` of the handler args: `request.url` is only parsed when a handler reads it. Own and
   * enumerable, so destructuring and spread work; shared by every request, so no closure per call.
   */
  static readonly #url: PropertyDescriptor & ThisType<Pick<MethodRunArgs, 'request'>> = {
    configurable: true,
    enumerable: true,
    get() {
      return this.request.url
    },
    set(value: unknown) {
      Object.defineProperty(this, 'url', { value, configurable: true, enumerable: true, writable: true })
    }
  }

  /** Parsed body; `undefined` when a hook already took it (as a stream, or from the native request). */
  static async #body(request: AsterRequest<Runtime>, logger: MethodRunArgs['instance']['logger']): Promise<unknown> {
    try {
      return await request.getBody()
    } catch (err) {
      if (BodyReadError.is(err)) throw err
      logger.debug('Body not available', { reason: err instanceof Error ? err.message : String(err) })
      return undefined
    }
  }

  /** Path params; `{}` when the route declares none. */
  static #params(request: AsterRequest<Runtime>): object {
    const params: unknown = request.url.getParams()
    return typeof params === 'object' && params !== null && !Array.isArray(params) ? params : {}
  }

  /** Query as a plain object: a repeated key (`?a=1&a=2`) becomes an array. */
  static #query(request: AsterRequest<Runtime>): Record<string, string | string[]> {
    const query: Record<string, string | string[]> = {}
    for (const [key, value] of new URLSearchParams(request.getSearch())) {
      const existing = Object.hasOwn(query, key) ? query[key] : undefined
      if (Array.isArray(existing)) existing.push(value)
      // Defined, not assigned: a `__proto__` key must not change the prototype.
      else Object.defineProperty(query, key, { value: existing === undefined ? value : [existing, value], enumerable: true, writable: true, configurable: true })
    }
    return query
  }

  /**
   * Validates one input and stores the parsed value (`trim`/`transform` applied) in the handler args.
   *
   * @returns `false` when it is invalid: `args.response` is then the 422.
   */
  static #validate(args: Record<string, unknown> & Pick<MethodRunArgs, 'response'>, key: 'params' | 'query' | 'schema', schema: AnySchema, value: unknown): boolean {
    const result = SchemaValidator.validate(schema, value)
    if (result.success) args[key] = result.data
    else args.response.validationError(HttpErrorBody.create(422, 'VALIDATION_FAILED', 'Validation failed', { issues: result.issues }))
    return result.success
  }

  /** @throws {TypeError} When the handler is not a function. */
  static #callable(fn: (...args: never[]) => unknown): (...args: never[]) => unknown {
    if (typeof fn !== 'function') throw new TypeError('The handler of a Method must be a function.')
    return fn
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
export interface Method<Props extends MethodProps = DefaultMethodProps> {
  /** Type only: carries `Props` to the core. */
  readonly [RouteProps]: Props
}

// The class types its own chain; only this signature relates the options to the result, which TypeScript cannot check on a generic return.
export const Method = MethodClass as MethodConstructor
