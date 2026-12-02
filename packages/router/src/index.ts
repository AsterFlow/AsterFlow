export { Method, MethodClass } from './controllers/Method'
export { Middleware } from './controllers/Middleware'
export { MiddlewareRunner } from './controllers/MiddlewareRunner'
export { RouteInspector } from './controllers/RouteInspector'
export { Router } from './controllers/Router'
export { SchemaValidator } from './controllers/SchemaValidator'

export type { RouteDefinition, RouterDefinition } from './types/inspect'
export type { MethodHandler, MethodKeys, MethodOptions, MethodProps, PluginContexts, RouteExtensions } from './types/method'
export type { AnyMiddleware, MiddlewareContinue, MiddlewareNext, MiddlewareOptions, MiddlewareRunArgs, MiddlewareRunResult } from './types/middleware'
export type { AnyRouter, RouterOptions } from './types/router'
export type { AnySchema, InferSchema, SchemaIssue, SchemaKind, SchemaResult } from './types/schema'

/* Named by the types of `Method` and `Router` chains: an exported route needs them in its declaration file. */
export type { RouteProps, RouterProps } from './types/inspect'
export type { DefaultMethodProps, FlattenUse, NormalizeMethods, OptionsProps, Route } from './types/method'
export type { JoinRouterPath, NormalizeRouterPrefix, RouterPathRoute, RouterTypeRoute, StripRouteGroups } from './types/router'
export type { MergeProps } from './types/utils'

/* Used by the core and the official plugins; not covered by SemVer (`@internal`). */
export { METHODS } from './types/method'
export type { PropsOf } from './types/inspect'
export type { MiddlewareOutput, MiddlewareResponses } from './types/middleware'
export type { NormalizeRoutePath } from './types/router'
export type { Prettify } from './types/utils'
export { joinRoutePath, stripRouteGroups } from './utils/path'
