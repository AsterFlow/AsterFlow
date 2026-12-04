import type { AnyMiddleware } from './middleware'
import type { MethodProps, RouteExtensions } from './method'
import type { AnyRouter } from './router'

/**
 * Phantom key (type only, never exists at runtime) that carries the route
 * `Props` for the core to infer path/verbs/handler. A symbol does not show up in
 * `.` autocomplete and cannot be assigned by accident.
 */
export declare const RouteProps: unique symbol

/** Phantom key of the `Router` (prefix and middlewares of the group, and what was given to `controller()`). */
export declare const RouterProps: unique symbol

/** Internal state of a route, read by core/plugins via `RouteInspector.inspect(route)`. */
export interface RouteDefinition<Props extends MethodProps = MethodProps> {
  /** Final path (without route groups); `''` until `@asterflow/fs` mounts it. */
  readonly path: Props['path']
  /** HTTP verbs of the route. */
  readonly methods: Props['methods']
  /** Middlewares in execution order. */
  readonly middlewares: Props['middlewares']
  /** Optional name (logs). */
  readonly name?: string
  /** Plugin records written by `RouteInspector.extend`. */
  readonly extensions: RouteExtensions
  /** Handler of `.handler(fn)`. */
  readonly handler: Props['handler']
  /** Schema of `.schema()`. */
  readonly schema: Props['schema'] | undefined
  /** Query schema of `.query()`. */
  readonly query: Props['query'] | undefined
  /** Path params schema of `.params()`. */
  readonly params: Props['params'] | undefined
}

/** Internal state of a `Router`. */
export interface RouterDefinition<
  Prefix extends string = string,
  Middlewares extends readonly AnyMiddleware[] = readonly AnyMiddleware[]
> {
  /** Normalized prefix. */
  readonly prefix: Prefix
  /** Middlewares inherited by the child routes. */
  readonly middlewares: Middlewares
  /** Last step of every chain started with `.type()`/`.path()`, and a copy of each route of `.controller()` (nested groups are flattened). */
  readonly routes: readonly AnyRouter[]
  /** Optional name. */
  readonly name?: string
  /** Optional description. */
  readonly description?: string
}

/** State of a `Router`, written only inside `@asterflow/router`. */
export interface RouterState extends Omit<RouterDefinition, 'prefix' | 'routes'> {
  prefix: string
  readonly routes: object[]
  /** `true` once its routes were copied into another group: it accepts no more. */
  attached?: boolean
}

/** State of a route, written only inside `@asterflow/router`. */
export interface MutableRouteState extends Omit<RouteDefinition, 'path'> {
  path: string
  /** Router that created the route, or that it was attached to. */
  readonly group?: RouterState
  /** Path inside the group, joined again when the prefix changes. */
  readonly subPath?: string
}

/** `Props` of a route (`Method`/`MethodClass`) through the phantom key; `never` for non-routes. */
export type PropsOf<R> = R extends { readonly [RouteProps]: infer P extends MethodProps } ? P : never
