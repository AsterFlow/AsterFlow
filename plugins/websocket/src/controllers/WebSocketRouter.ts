import { ErrorLog, type AnyAsterflow, type RouteMatch } from 'asterflow'
import type { AnyWebSocketRouteOptions, WebSocketRequest } from '../types/websocket'
import { WebSocketError } from './WebSocketError'

/** `RouteMatch` do core (`app.matchRoute`), com os params já como o pedido os expõe. */
export type WebSocketCoreMatch = RouteMatch<NonNullable<ReturnType<AnyAsterflow['matchRoute']>>['entry'], Record<string, unknown>>

export interface WebSocketRouteMatch {
  match: WebSocketCoreMatch
  options: AnyWebSocketRouteOptions
}

/** Casa um pedido de upgrade com uma rota que declarou `.ws()` (um por upgrader/app). */
export class WebSocketRouter {
  constructor(readonly app: Pick<AnyAsterflow, 'matchRoute'>) {}

  /**
   * Busca a rota pelo `this.app.matchRoute('GET', ...)` do core (o handshake é
   * sempre `GET`; outro método numa rota `.ws()` também casa aqui e é recusado
   * com 400 pela validação). Não lê os params: use `resolve()` dentro do
   * try do handshake.
   */
  match(request: WebSocketRequest): WebSocketRouteMatch | undefined {
    const match = this.app.matchRoute('GET', request.url.getPathname())
    const options = match?.route.extensions.ws
    if (!match || !options) return undefined
    return { match, options }
  }

  /**
   * Lê os params (lança `WebSocketError` 400 `WS_INVALID_PARAMS` se um valor
   * tipado não casa) e aplica o parser da rota em `request.url`, como o
   * `handleRequest`, para o hook `upgrade` e o `checkOrigin` lerem os params.
   */
  resolve(route: WebSocketRouteMatch, request: WebSocketRequest): Record<string, unknown> {
    let params: Record<string, unknown>
    try {
      params = route.match.params
    } catch (err) {
      // Não usa `tryParams()`: ele embrulha QUALQUER erro em `ErrorLog`, e uma
      // falha interna (um `Error` comum) deve subir para o `reject` (log + 500).
      if (err instanceof ErrorLog) throw new WebSocketError(400, 'WS_INVALID_PARAMS', err.message)
      throw err
    }
    if (route.match.isDynamic) request.url = route.match.url
    return params
  }
}
