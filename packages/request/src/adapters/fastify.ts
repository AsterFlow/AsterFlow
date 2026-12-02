import type { FastifyRequest } from 'fastify'
import type { IncomingMessage, ServerResponse } from 'http'
import type { TLSSocket } from 'tls'
import type { Runtime } from '../types/runtime'
import { Request as AsterRequest } from '../controllers/Request'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { HeaderMap } from '../utils/headers'
import { MessageBody } from '../utils/MessageBody'
import { requestTarget } from '../utils/RequestTarget'

/**
 * `AsterRequest` over the Fastify request. The body is read and parsed here, like on every
 * other runtime, unless a content-type parser already produced `request.body`;
 * `getBodyStream()` is `null` in that case. `getIp()` is the socket address; Fastify's
 * `request.ip`, which follows its `trustProxy`, stays on `asterRequest.raw.ip`.
 *
 * @param request - Fastify request.
 * @param Ctor - Request class of the app (with mixins); default `Request`.
 * @param output - `reply.raw`; with it `request.signal` aborts when the client disconnects.
 */
export function createFastifyRequest(request: FastifyRequest, Ctor: typeof AsterRequest = AsterRequest, output?: ServerResponse): AsterRequest<Runtime.Fastify> {
  if (!request) throw new Error('[FastifyAdapter] Request object is required')

  // A hand-made request (tests) may have no `raw`: its own fields have the same shape.
  const message = request.raw ?? (request as unknown as IncomingMessage)
  const body = new MessageBody(message, output, () => ({ body: request.body }))
  const instance: AsterRequest<Runtime.Fastify> = new Ctor<Runtime.Fastify>(request, {
    getBody: (options) => body.read(instance, options),
    getBodySize: () => body.size,
    getBodyStream: () => body.stream(instance),
    getIp: () => message.socket?.remoteAddress,
    getProtocol: () => (message.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http',
    ...(output ? { getSignal: () => DisconnectSignal.from(output, message) } : {}),
    getHeaders: () => HeaderMap.flatten(request.headers),
    // No `rawHeaders` (structural/mock request): `AsterRequest` falls back to `getHeaders()`.
    ...(message.rawHeaders ? { getRawHeaders: () => HeaderMap.pairs(message.rawHeaders) } : {}),
    getPathname: () => requestTarget(request.url),
    getMethod: () => (request.method || 'GET').toUpperCase()
  })
  return instance
}
