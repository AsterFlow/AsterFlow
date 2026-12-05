export { Method, MethodClass } from './controllers/Method'
export { Match } from './controllers/Match'
export { Middleware } from './controllers/Middleware'
export { Router, RouterClass } from './controllers/Router'
export { Routes } from './controllers/Routes'
export { augment, extend, inspect, mount } from './utils/route'
export { register, validate, vendor } from './utils/schema'

export type { RouteDefinition, RouterDefinition } from './types/inspect'
export type { MethodHandler, MethodKeys, MethodOptions, MethodProps, MethodRunArgs, PluginContexts, RouteExtensions } from './types/method'
export type { AnyMiddleware, MiddlewareContinue, MiddlewareNext, MiddlewareOptions, MiddlewareRunArgs, MiddlewareRunResult } from './types/middleware'
export type { AnyRouter, RouterOptions } from './types/router'
export type { MatchUrl, RouteEntry, RoutesOptions } from './types/routes'
export type { AnySchema, InferSchema, SchemaAdapter, SchemaIssue, SchemaResult, Schemas } from './types/schema'

/* Named by the types of `Method` and `Router` chains: an exported route needs them in its declaration file. */
export type { RouteProps, RouterProps } from './types/inspect'
export type { BuiltMethod, DefaultMethodProps, HandlerArgs, HandlerResult, NoHandler, FlattenUse, NormalizeMethods, OptionsProps, Route } from './types/method'
export type { JoinRouterPath, NormalizeRouterPrefix, RouterConstructor, RouterPathRoute, RouterTypeRoute, StripRouteGroups } from './types/router'
export type { RoutesContext } from './types/routes'
export type { MergeProps } from './types/utils'

/* Used by the core and the official plugins; not covered by SemVer (`@internal`). */
export { METHODS } from './types/method'
export type { PropsOf } from './types/inspect'
export type { MiddlewareOutput, MiddlewareResponses } from './types/middleware'
export type { NormalizeRoutePath } from './types/router'
export type { Prettify } from './types/utils'
export { joinRoutePath, stripRouteGroups } from './utils/path'
