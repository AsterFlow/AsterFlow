import type { Request as ExpressRequest } from 'express'
import type { ServerResponse } from 'http'
import type { TLSSocket } from 'tls'
import type { RawBodyCarrier } from '../types/parsedBody'
import type { Runtime } from '../types/runtime'
import { Request as AsterRequest } from '../controllers/Request'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { HeaderMap } from '../utils/headers'
import { MessageBody } from '../utils/MessageBody'
import { requestTarget } from '../utils/RequestTarget'

/**
 * `AsterRequest` over the Express request. The body is read and parsed here, like on every
 * other runtime, unless a body parser (`express.json()`) already produced `request.body`;
 * `getBodyStream()` is `null` in that case.
 *
 * @param request - Express request.
 * @param Ctor - Request class of the app (with mixins); default `Request`.
 * @param output - Express response; with it `request.signal` aborts when the client disconnects.
 */
export function createExpressRequest(request: ExpressRequest, Ctor: typeof AsterRequest = AsterRequest, output?: ServerResponse): AsterRequest<Runtime.Express> {
  if (!request) throw new Error('[ExpressAdapter] Request object is required')

  const body = new MessageBody(request, output, () => ({ body: request.body, rawBody: (request as RawBodyCarrier).rawBody }))
  const instance: AsterRequest<Runtime.Express> = new Ctor<Runtime.Express>(request, {
    getBody: (options) => body.read(instance, options),
    getBodySize: () => body.size,
    getBodyStream: () => body.stream(instance),
    getIp: () => request.socket?.remoteAddress,
    getProtocol: () => (request.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http',
    ...(output ? { getSignal: () => DisconnectSignal.from(output, request) } : {}),
    getHeaders: () => HeaderMap.flatten(request.headers),
    // No `rawHeaders` (structural/mock request): `AsterRequest` falls back to `getHeaders()`.
    ...(request.rawHeaders ? { getRawHeaders: () => HeaderMap.pairs(request.rawHeaders) } : {}),
    getPathname: () => requestTarget(request.originalUrl || request.url),
    getMethod: () => (request.method || 'GET').toUpperCase()
  })
  return instance
}
