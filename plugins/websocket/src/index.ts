import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/websocketExtension'
import { WebSocketError } from './controllers/WebSocketError'
import { WebSocketHub } from './controllers/WebSocketHub'
import { WebSocketCloseCode } from './controllers/WebSocketMessage'
import { WebSocketUpgrader } from './controllers/WebSocketUpgrader'
import './types/asterflow.d.ts'
import { DEFAULT_CONFIG, type WebSocketConfig } from './types/websocket'

export { WebSocketConnection, type WebSocketLogger } from './controllers/WebSocketConnection'
export { WebSocketError } from './controllers/WebSocketError'
export { WebSocketHub, WebSocketRoom, type AnyWebSocketConnection } from './controllers/WebSocketHub'
export { WebSocketCloseCode, type WebSocketIssue } from './controllers/WebSocketMessage'
export * from './types/websocket'

export const websocketPlugin = Plugin
  .create({ name: 'websocket' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<WebSocketConfig>(DEFAULT_CONFIG)
  .extends((app) => ({ websocket: WebSocketHub.for(app) }))
  .on('beforeInitialize', (app, context, logger) => { WebSocketUpgrader.attach(app, context, app.websocket, logger) })
  .on('onRequest', ({ request, response, router }) => {
    // Bun: recusa do handshake guardada pelo upgrader (o handler só devolve boolean).
    const rejected = WebSocketUpgrader.takeRejection(request)
    if (rejected) return rejected.toResponse(response)
    // GET comum numa rota só-WebSocket.
    if (router?.route.extensions.ws && !router.route.getHandler()) {
      return new WebSocketError(426, 'WS_UPGRADE_REQUIRED', 'This route only accepts WebSocket connections', {
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13'
      }).toResponse(response)
    }
  })
  .on('beforeClose', (app, context) => app.websocket.closeAll(WebSocketCloseCode.GOING_AWAY, 'Server shutting down', context.closeTimeout))
  .on('onClose', (app) => WebSocketUpgrader.release(app))

export default websocketPlugin
