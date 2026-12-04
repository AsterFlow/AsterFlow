import type { Runtime } from '@asterflow/adapter'
import type { AnyAsterflow } from 'asterflow'
import type { AsterRequest } from '@asterflow/request'
import type { Responders, AsterResponse } from '@asterflow/response'
import type { Analyze } from 'url-ast'
import type { AnyMiddleware, MiddlewareOutput } from './middleware'
import type { StripRouteGroups } from './router'
import type { AnySchema, InferSchema } from './schema'
import type { MergeProps } from './utils'
import type { MethodClass } from '../controllers/Method'

/** HTTP verbs accepted by the routes. */
export const METHODS = ['all', 'get', 'post', 'put', 'delete', 'options', 'head', 'patch'] as const

/** HTTP verb accepted by a route. */
export type MethodKeys = typeof METHODS[number]

/** Normalizes `type()` into a tuple: `'post'` becomes `readonly ['post']`. */
export type NormalizeMethods<K extends MethodKeys | readonly MethodKeys[]> =
  K extends readonly MethodKeys[] ? K : readonly [K]

/** Input accepted by `.use()` and by the `use` options: single item or array. */
export type UseInput = AnyMiddleware | readonly AnyMiddleware[]

/** Flattens the variadic arguments of `.use(a, [b, c])` into a single tuple. */
export type FlattenUse<Args extends readonly unknown[]> =
  Args extends readonly [infer Head, ...infer Tail]
    ? Head extends readonly AnyMiddleware[]
      ? [...Head, ...FlattenUse<Tail>]
      : Head extends AnyMiddleware ? [Head, ...FlattenUse<Tail>] : never
    : []

/** Per-route plugin data (`route.extensions`); plugins type their own key through augmentation. */
export interface RouteExtensions {
  [key: string]: unknown
  /**
   * `true`: the core does not read the body before the route (nothing is buffered). The
   * handler and the middlewares receive `schema: undefined`, `.schema()` is not
   * applied and the body stays in `request.getBodyStream()` (proxy, upload).
   */
  rawBody?: boolean
  /**
   * Name of the plugin that answers the route without a `.handler()` (proxy, WebSocket).
   * `listen()` refuses a route that has neither.
   */
  servedBy?: string
  /**
   * Names of the plugins whose route options (`.auth()`, `.rateLimit()`...) this route
   * uses. `listen()` refuses the route when one of them is not registered.
   */
  requiredPlugins?: readonly string[]
}

/** Single definition that types a route; each builder link changes only the field that changes. */
export interface MethodProps {
  responder: Responders
  path: string
  /** Where the route answers inside a group when it has no path of its own; absent when it has one. */
  mount?: string | undefined
  drive: Runtime
  methods: readonly MethodKeys[]
  schema: AnySchema
  query: AnySchema | undefined
  params: AnySchema | undefined
  middlewares: readonly AnyMiddleware[]
  requestExt: Record<string, unknown>
  /** Supertype of every handler: keeps the `H` captured in `.handler(fn)`. */
  handler: ((...args: never[]) => unknown) | undefined
}

/** Props of a newly created route: `GET`, without middlewares or handler. */
export interface DefaultMethodProps extends MethodProps {
  methods: readonly ['get']
  query: undefined
  params: undefined
  middlewares: []
  requestExt: {}
  handler: undefined
}

/** Route props from a partial patch over `DefaultMethodProps`. */
export type Route<Patch extends object = {}> = MergeProps<DefaultMethodProps, Patch>

/** Options of `new Method(options)`; the handler only comes in through `.handler(fn)`. */
export type MethodOptions = {
  path?: string
  name?: string
  methods?: readonly MethodKeys[]
  use?: UseInput
  schema?: AnySchema
  query?: AnySchema
  params?: AnySchema
}

/** Props inferred from the literal options of `new Method({...})`. */
export type OptionsProps<O extends MethodOptions> = Route<{
  path: O extends { path: infer P extends string } ? StripRouteGroups<P> extends '' ? string : StripRouteGroups<P> : string
  mount: O extends { path: infer P extends string } ? StripRouteGroups<P> extends '' ? '' : undefined : 'path' extends keyof O ? undefined : ''
  methods: O extends { methods: infer M extends readonly MethodKeys[] } ? M : readonly ['get']
  middlewares: O extends { use: infer U extends UseInput } ? FlattenUse<[U]> : []
  schema: O extends { schema: infer S extends AnySchema } ? S : AnySchema
  query: O extends { query: infer Q extends AnySchema } ? Q : undefined
  params: O extends { params: infer P extends AnySchema } ? P : undefined
}>

/** Handler base keys that middleware `next()` cannot overwrite. */
type BaseHandlerKeys<Props extends MethodProps> =
  | 'instance' | 'request' | 'response' | 'url' | 'schema' | 'plugins'
  | (Props['query'] extends AnySchema ? 'query' : never)
  | (Props['params'] extends AnySchema ? 'params' : never)

/**
 * Spreads the middleware context directly into the handler args. The base
 * keys are omitted: a middleware does not overwrite `response` through `next()`.
 */
export type SpreadMiddlewareContext<
  Context,
  Reserved extends PropertyKey = 'instance' | 'request' | 'response' | 'url' | 'schema' | 'plugins'
> =
  Context extends Record<string, unknown>
    ? Omit<Context, Reserved>
    : unknown

/**
 * Plugin contexts seen in the `plugins` argument of the handlers. Routes
 * are created before the app (and may go to several apps), so the plugins
 * of the app cannot be inferred by `Method`: each plugin (or the app) types its
 * key through augmentation, e.g.:
 * `declare module '@asterflow/router' { interface PluginContexts { secret: string } }`.
 * Without augmentation, the argument stays `Record<string, unknown>`; with it, only
 * the declared keys (a misspelled key does not compile).
 */
export interface PluginContexts {}

/** Handler signature of a route, derived from its props. */
export type MethodHandler<Props extends MethodProps> = (args: {
  instance: AnyAsterflow
  request: ExtendedRequest<Props['drive'], Props['requestExt']>
  response: AsterResponse<Props['responder']>
  url: Analyze<string, Analyze<Props['path']>>
  schema: InferSchema<Props['schema']>
  /**
   * Plugin contexts flattened into one object (equal keys: the last
   * `use()` wins). For the context of one plugin without collision: `instance.plugin(plugin)`.
   */
  plugins: [keyof PluginContexts] extends [never] ? Record<string, unknown> : PluginContexts
}
  & (Props['query'] extends AnySchema ? { query: InferSchema<Props['query']> } : {})
  & (Props['params'] extends AnySchema ? { params: InferSchema<Props['params']> } : {})
  & SpreadMiddlewareContext<MiddlewareOutput<Props['middlewares']>, BaseHandlerKeys<Props>>) =>
  | Promise<AsterResponse<Props['responder']>>
  | AsterResponse<Props['responder']>

/** Input of `Method.run`. */
export interface MethodRunArgs {
  /** App that answers the request. */
  instance: AnyAsterflow
  request: AsterRequest<Runtime>
  response: AsterResponse
  /** Plugin contexts flattened into one object. */
  plugins: Record<string, unknown>
}

/** `RequestExt` replaces (not only adds to) the keys of the base request. */
export type ExtendedRequest<
  Drive extends Runtime,
  RequestExt extends Record<string, unknown>
> = Omit<AsterRequest<Drive>, keyof RequestExt> & RequestExt

/**
 * Type of the constructor exported as `Method`: the `MethodClass` static with a
 * generic `new`, inferring `Props` from the options passed.
 */
export type MethodConstructor = Omit<typeof MethodClass, 'prototype'> & {
  new <const O extends MethodOptions = {}>(options?: O): MethodClass<OptionsProps<O>>
  readonly prototype: MethodClass
}
