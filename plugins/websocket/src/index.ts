import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/websocketExtension'
import { UpgradeGuards } from './controllers/UpgradeGuards'
import { WebSocketError } from './controllers/WebSocketError'
import { WebSocketHub } from './controllers/WebSocketHub'
import { WebSocketCloseCode } from './controllers/WebSocketMessage'
import { WebSocketUpgrader } from './controllers/WebSocketUpgrader'
import { WebSocketValidation } from './controllers/WebSocketValidation'
import './types/asterflow.d.ts'
import { DEFAULT_CONFIG } from './controllers/websocketConfig'
import type { WebSocketConfig } from './types/websocket'

export { DEFAULT_CONFIG } from './controllers/websocketConfig'
export { WebSocketConnection } from './controllers/WebSocketConnection'
export { WebSocketError } from './controllers/WebSocketError'
export { WebSocketHub, WebSocketRoom } from './controllers/WebSocketHub'
export { WebSocketCloseCode } from './controllers/WebSocketMessage'
export type { WebSocketLogger } from './types/websocketConnection'
export type { AnyWebSocketConnection } from './types/websocketHub'
export * from './types/websocket'

export const websocketPlugin = Plugin
  .create({ name: 'websocket', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<WebSocketConfig>(DEFAULT_CONFIG)
  .extends(({ instance }) => ({ websocket: WebSocketHub.for(instance) }))
  .on('beforeInitialize', ({ instance, context, logger }) => {
    WebSocketValidation.config(context)
    WebSocketUpgrader.attach(instance, context, instance.websocket, logger)
  })
  // Bun routes a refused handshake like a plain request: the answer is ready, the other hooks already ran.
  .on('onRequest', ({ request }) => WebSocketUpgrader.takeRefusal(request), { order: 'first', priority: 1000 })
  // After the guards of the other plugins, before the http-proxy (-1000), which answers the request.
  .on('onRequest', ({ request, response, router }) => {
    if (UpgradeGuards.pass(request)) return response
    /** Plain GET on a WebSocket-only route. */
    if (router?.definition.extensions.ws && !router.definition.handler) {
      return new WebSocketError(426, 'WS_UPGRADE_REQUIRED', 'This route only accepts WebSocket connections', {
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13'
      }).toResponse(response)
    }
  }, { order: 'last', priority: -999 })
  .on('beforeClose', ({ instance, context }) => {
    WebSocketUpgrader.for(instance)?.drain()
    return instance.websocket.closeAll(WebSocketCloseCode.GOING_AWAY, 'Server shutting down', context.closeTimeout)
  })
  .on('onClose', ({ instance }) => WebSocketUpgrader.release(instance))

export default websocketPlugin
