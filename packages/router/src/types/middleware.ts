import type { Runtime } from '@asterflow/request'
import type { Request } from '@asterflow/request'
import type { AsterResponse, BaseContext, BodyMap, Responders } from '@asterflow/response'
import type { Middleware } from '../controllers/Middleware'

/**
 * Short-circuit response of `onRun` with `Responder`: status and body
 * must fit the declared schema. It is the constraint (and the default) of the 4th
 * `Middleware` generic; the `number` status (not literal) makes a
 * middleware with explicit generics not contribute to `RouteResponses`.
 */
export type AnyShortCircuit<Responder extends Responders = Responders> =
  AsterResponse<Responder, BodyMap<Responder>, keyof BodyMap<Responder>, BaseContext>

/** Any middleware, whatever its responder, path, context and short-circuit responses. */
// Justified `any`: `any` in Result accepts any union of short-circuits (variance).
export type AnyMiddleware = Middleware<Responders, string, Record<string, unknown>, any>

/**
 * Union of the short-circuit responses of a middleware tuple (the 4th
 * `Result` generic, inferred from the union of the `onRun` `return response.x(...)`;
 * each status with its exact body).
 */
export type MiddlewareResponses<Ms extends readonly AnyMiddleware[]> =
  // Justified `any`: only reads the 4th generic, any responder/context.
  Ms[number] extends infer M ? M extends Middleware<any, string, any, infer Result> ? Result : never : never

/** Accumulates the contexts (`P`) returned by the middlewares into a single object. */
export type MiddlewareOutput<Ms extends readonly AnyMiddleware[]> =
  // Justified `any`: only reads the 3rd generic.
  Ms extends readonly [Middleware<Responders, string, infer P, any>, ...infer Rest extends readonly AnyMiddleware[]]
    ? P & MiddlewareOutput<Rest>
    : unknown

/** Key (type only) of the `next()` return. */
declare const continueBrand: unique symbol

/**
 * Return of `next(params)`, opaque: only `next()` creates it, so an object literal is not a
 * valid result of `onRun`. The key also lets TS separate, in the union of `onRun` returns, the
 * branch that continues the chain (`Parameters`) from the short-circuit responses
 * (`Result`), even with several different `return response.x(...)`.
 */
export interface MiddlewareContinue<Parameter extends Record<string, unknown>> {
  readonly [continueBrand]: Parameter
}

/** Continues the chain: `params` is merged into the context the handler receives spread. */
export type MiddlewareNext = <Parameter extends Record<string, unknown>>(params: Parameter) => MiddlewareContinue<Parameter>

/**
 * Return of `onRun`: `next(params)` continues the chain; an `AsterResponse`
 * (e.g. `response.unauthorized(...)`) ends it at once, without running the handler.
 * `Result` is the exact union of those responses (inferred when the
 * `Middleware` generics are not passed by hand).
 */
export type MiddlewareResult<
  Responder extends Responders = Responders,
  Parameters extends Record<string, unknown> = Record<string, unknown>,
  Result extends AnyShortCircuit<Responder> = AnyShortCircuit<Responder>,
> = MiddlewareContinue<Parameters> | Result

/** Options of `new Middleware(...)`. */
export type MiddlewareOptions<
  Responder extends Responders = Responders,
  Name extends string = string,
  Parameters extends Record<string, unknown> = Record<string, unknown>,
  Result extends AnyShortCircuit<Responder> = AnyShortCircuit<Responder>,
> = {
  name: Name
  onRun (args: {
    response: AsterResponse<Responder>
    request: Request<Runtime>
    /** Body NOT validated yet: the route schema runs after the middlewares. */
    schema: unknown
    /**
     * Context accumulated by the chain up to this middleware - what the
     * previous middlewares returned in `next(params)`.
     *
     * Lets a middleware reuse the work of the previous one (e.g. the
     * user already authenticated by a `Router` `requireAuth`) instead of
     * repeating the validation.
     */
    context: Record<string, unknown>
    next: MiddlewareNext
  }): MiddlewareResult<Responder, Parameters, Result> | Promise<MiddlewareResult<Responder, Parameters, Result>>
}

/** Input of `MiddlewareRunner.run`. */
export interface MiddlewareRunArgs {
  request: Request<Runtime>
  response: AsterResponse
  /** Body handed to the middlewares as `schema`; leave it out when it was not read. */
  body?: unknown
}

/** Result of `MiddlewareRunner.run`. */
export interface MiddlewareRunResult {
  /** Set when a middleware refused the request: send it and do not run the route. */
  response?: AsterResponse
  /** Everything the middlewares passed to `next()`. */
  context: Record<string, unknown>
}
