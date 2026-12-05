import type { Runtime } from '@asterflow/adapter'
import type { AnyAsterflow } from 'asterflow'
import type { AsterRequest } from '@asterflow/request'
import type { Responders, AsterResponse } from '@asterflow/response'
import type { Analyze } from 'url-ast'
import type { AnyMiddleware, MiddlewareOutput } from './middleware'
import type { StripRouteGroups } from './router'
import type { AnySchema, InferSchema } from './schema'
import type { MergeProps } from './utils'
import type { Method, MethodClass } from '../controllers/Method'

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

/**
 * Props of a finished route, in one flat interface. The app carries the type of every route, and
 * TypeScript walks all of them again on each `.controller()`: nested `MergeProps` repeat the
 * middlewares in every layer, which made long chains fail with TS2589.
 */
export interface FinishedProps<
  Responder extends Responders,
  Path extends string,
  Mount extends string | undefined,
  Drive extends Runtime,
  Methods extends readonly MethodKeys[],
  Schema extends AnySchema,
  Query extends AnySchema | undefined,
  Params extends AnySchema | undefined,
  Middlewares extends readonly AnyMiddleware[],
  RequestExt extends Record<string, unknown>,
  Handler extends MethodProps['handler']
> {
  responder: Responder
  path: Path
  mount: Mount
  drive: Drive
  methods: Methods
  schema: Schema
  query: Query
  params: Params
  middlewares: Middlewares
  requestExt: RequestExt
  handler: Handler
}

/** `Props` closed by `Handler`. */
export type Finish<Props extends MethodProps, Handler extends MethodProps['handler']> = FinishedProps<
  Props['responder'], Props['path'], Props['mount'], Props['drive'], Props['methods'], Props['schema'],
  Props['query'], Props['params'], Props['middlewares'], Props['requestExt'], Handler
>

/**
 * Options of `new Method(options)`: each one is the same as the step of the chain with its name.
 * One type parameter per option, and not one for the whole object: the editor then suggests
 * the options of an empty object, and `handler` is typed by the others.
 */
export interface MethodOptions<
  Path extends string | undefined = string | undefined,
  Type extends MethodKeys | readonly MethodKeys[] | undefined = MethodKeys | readonly MethodKeys[] | undefined,
  Use extends UseInput | undefined = UseInput | undefined,
  Schema extends AnySchema | undefined = AnySchema | undefined,
  Query extends AnySchema | undefined = AnySchema | undefined,
  Params extends AnySchema | undefined = AnySchema | undefined,
  Handler = MethodProps['handler']
> {
  /** Path of the route. With `@asterflow/fs` it comes from the file. */
  path?: Path
  /** Name of the route in the logs. */
  name?: string
  /** One HTTP verb or a list; `'get'` by default. */
  type?: Type
  /** One middleware or a list. */
  use?: Use
  /** Validates the body: any Standard Schema. */
  schema?: Schema
  /** Validates the query string. */
  query?: Query
  /** Validates the path params. */
  params?: Params
  /** Answers the request. With it the route is finished: there are no more steps. */
  handler?: Handler
}

/** Props of a route from the types of its options; an absent one is `undefined` or missing. */
export type OptionsProps<O extends object> = Route<{
  path: O extends { path: infer P extends string } ? StripRouteGroups<P> extends '' ? string : StripRouteGroups<P> : string
  mount: O extends { path: infer P extends string } ? StripRouteGroups<P> extends '' ? '' : undefined : ''
  methods: O extends { type: infer K extends MethodKeys | readonly MethodKeys[] } ? NormalizeMethods<K> : readonly ['get']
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

/** Argument of the handler of a route, derived from its props. */
export type HandlerArgs<Props extends MethodProps> = {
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
  & SpreadMiddlewareContext<MiddlewareOutput<Props['middlewares']>, BaseHandlerKeys<Props>>

/** What a handler returns. */
export type HandlerResult<Responder extends Responders = Responders> = Promise<AsterResponse<Responder>> | AsterResponse<Responder>

/** Handler signature of a route, derived from its props. */
export type MethodHandler<Props extends MethodProps> = (args: HandlerArgs<Props>) => HandlerResult<Props['responder']>

declare const Absent: unique symbol

/** Result of a `new Method(options)` without `handler` (type only). No handler can return it. */
export interface NoHandler {
  readonly [Absent]: never
}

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

/** Type of the constructor exported as `Method`: the `MethodClass` static with a `new` that infers the `Props` from the options. */
export type MethodConstructor = Omit<typeof MethodClass, 'prototype'> & {
  new <
    const Path extends string | undefined = undefined,
    const Type extends MethodKeys | readonly MethodKeys[] | undefined = undefined,
    const Use extends UseInput | undefined = undefined,
    const Schema extends AnySchema | undefined = undefined,
    const Query extends AnySchema | undefined = undefined,
    const Params extends AnySchema | undefined = undefined,
    Result extends HandlerResult | NoHandler = NoHandler
  >(options?: MethodOptions<Path, Type, Use, Schema, Query, Params, (args: HandlerArgs<OptionsProps<{ path: Path, type: Type, use: Use, schema: Schema, query: Query, params: Params }>>) => Result>): BuiltMethod<OptionsProps<{ path: Path, type: Type, use: Use, schema: Schema, query: Query, params: Params }>, Result>
  readonly prototype: MethodClass
}

/** What `new Method(options)` returns: a finished route with `handler`, the builder without it. */
export type BuiltMethod<Props extends MethodProps, Result> =
  [Result] extends [never] ? Method<Finish<Props, (args: HandlerArgs<Props>) => Result>>
    : [Result] extends [NoHandler] ? MethodClass<Props>
      : Method<Finish<Props, (args: HandlerArgs<Props>) => Result>>
