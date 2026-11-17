import type { Runtime } from '@asterflow/adapter'
import type { Request } from '@asterflow/request'
import type { Responders, AsterResponse } from '@asterflow/response'
import type { Middleware } from '../controllers/Middleware'

export type AnyMiddleware = Middleware<Responders, string, Record<string, unknown>>

/** Acumula os contextos (`P`) devolvidos pelos middlewares em um único objeto. */
export type MiddlewareOutput<Ms extends readonly AnyMiddleware[]> =
  Ms extends readonly [Middleware<Responders, string, infer P>, ...infer Rest extends readonly AnyMiddleware[]]
    ? P & MiddlewareOutput<Rest>
    : unknown

/** Continua a cadeia: `params` é fundido no contexto que o handler recebe espalhado. */
export type MiddlewareNext = <Parameter extends Record<string, unknown>>(params: Parameter) => Parameter

/**
 * Retorno de `onRun`: `next(params)` continua a cadeia; um `AsterResponse`
 * (ex.: `response.unauthorized(...)`) encerra na hora, sem rodar o handler.
 */
export type MiddlewareResult<
  Responder extends Responders = Responders,
  Parameters extends Record<string, unknown> = Record<string, unknown>,
> = Parameters | AsterResponse<Responder>

export type MiddlewareOptions<
  Responder extends Responders = Responders,
  Name extends string = string,
  Parameters extends Record<string, unknown> = Record<string, unknown>,
> = {
  name: Name
  onRun (args: {
    response: AsterResponse<Responder>
    request: Request<Runtime>
    /** Body ainda NÃO validado: o schema da rota roda depois dos middlewares. */
    schema: unknown
    /**
     * Contexto acumulado pela cadeia até este middleware - o que os
     * middlewares anteriores devolveram em `next(params)`.
     *
     * Permite que um middleware reaproveite o trabalho do anterior (ex.: o
     * usuário já autenticado por um `requireAuth` do `Router`) em vez de
     * repetir a validação.
     */
    context: Record<string, unknown>
    next: MiddlewareNext
  }): MiddlewareResult<Responder, Parameters> | Promise<MiddlewareResult<Responder, Parameters>>
}
