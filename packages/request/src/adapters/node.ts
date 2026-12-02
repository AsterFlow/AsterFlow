import type { IncomingMessage, ServerResponse } from 'http'
import type { TLSSocket } from 'tls'
import type { Runtime } from '../types/runtime'
import { Request as AsterRequest } from '../controllers/Request'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { HeaderMap } from '../utils/headers'
import { MessageBody } from '../utils/MessageBody'
import { requestTarget } from '../utils/RequestTarget'

/**
 * `AsterRequest` over Node's `IncomingMessage`.
 *
 * @param request - Incoming message.
 * @param Ctor - Request class of the app (with mixins); default `Request`.
 * @param output - Response of the message; with it `request.signal` aborts when the client disconnects.
 */
export function createNodeRequest(request: IncomingMessage, Ctor: typeof AsterRequest = AsterRequest, output?: ServerResponse): AsterRequest<Runtime.Node> {
  if (!request) throw new Error('[NodeAdapter] Request object is required')

  const body = new MessageBody(request, output)
  let method: string | undefined
  const instance: AsterRequest<Runtime.Node> = new Ctor<Runtime.Node>(request, {
    getBody: (options) => body.read(instance, options),
    getBodySize: () => body.size,
    getBodyStream: () => body.stream(instance),
    getProtocol: () => (request.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http',
    getIp: () => request.socket?.remoteAddress,
    ...(output ? { getSignal: () => DisconnectSignal.from(output, request) } : {}),
    getHeaders: () => HeaderMap.flatten(request.headers),
    // No `rawHeaders` (structural/mock request): `AsterRequest` falls back to `getHeaders()`.
    ...(request.rawHeaders ? { getRawHeaders: () => HeaderMap.pairs(request.rawHeaders) } : {}),
    getPathname: () => requestTarget(request.url),
    // Uppercased once: llhttp already sends uppercase, structural requests may not.
    getMethod: () => method ??= (request.method || 'GET').toUpperCase()
  })
  return instance
}
