import type { AnyAsterflow } from 'asterflow'
import { ErrorLog } from 'url-ast'
import type { WebSocketRequest } from '../types/websocket'
import type { WebSocketRouteMatch } from '../types/websocketRouter'
import { WebSocketError } from './WebSocketError'

/** Matches an upgrade request with a route that declared `.ws()` (one per upgrader/app). */
export class WebSocketRouter {
  constructor(readonly app: Pick<AnyAsterflow, 'matchRoute'>) {}

  /**
   * Looks the route up through the core `this.app.matchRoute('GET', ...)` (the handshake is
   * always `GET`; another method on a `.ws()` route also matches here and is refused
   * with 400 by the validation). It does not read the params: use `resolve()` inside the
   * handshake's try block.
   */
  match(request: WebSocketRequest): WebSocketRouteMatch | undefined {
    const match = this.app.matchRoute('GET', request.url.getPathname())
    const options = match?.entry.definition.extensions.ws
    if (!match || !options) return undefined
    return { match, options }
  }

  /**
   * Reads the params (throws `WebSocketError` 400 `WS_INVALID_PARAMS` if a typed
   * value does not match) and applies the route parser on `request.url`, like
   * `handleRequest`, so the `upgrade` hook and `checkOrigin` can read the params.
   */
  resolve(route: WebSocketRouteMatch, request: WebSocketRequest): Record<string, unknown> {
    let params: Record<string, unknown>
    try {
      params = route.match.params
    } catch (err) {
      // Does not use `tryParams()`: it wraps ANY error in `ErrorLog`, and an
      // internal failure (a plain `Error`) must go up to `reject` (log + 500).
      if (err instanceof ErrorLog) throw new WebSocketError(400, 'WS_INVALID_PARAMS', err.message)
      throw err
    }
    if (route.match.isDynamic) request.url = route.match.url
    return params
  }
}
