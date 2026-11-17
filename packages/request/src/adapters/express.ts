import type { Runtime } from '@asterflow/adapter'
import type { Request as ExpressRequest } from 'express'
import type { ServerResponse } from 'http'
import type { TLSSocket } from 'tls'
import { Request as AsterRequest } from '../controllers/Request'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { HeaderMap } from '../utils/headers'
import { ParsedBody } from '../utils/ParsedBody'

/**
 * `AsterRequest` sobre o request do Express (o body já vem parseado pelo middleware).
 *
 * `getBodyStream()` é `null` quando um body parser (ex.: `express.json()`) já
 * consumiu o corpo: monte rotas de streaming (proxy) sem esses parsers.
 * `getIp()` usa `req.socket.remoteAddress` (não `req.ip`): a política de
 * trust proxy fica com os plugins.
 */
/**
 * `Ctor`: classe efetiva de `Request` no app (mixins); padrão `Request`.
 * `output`: o `res` do Express; com ele `request.signal` aborta quando o cliente desconecta.
 */
export function createExpressRequest(request: ExpressRequest, Ctor: typeof AsterRequest = AsterRequest, output?: ServerResponse): AsterRequest<Runtime.Express> {
  if (!request) throw new Error('[ExpressAdapter] Request object is required')

  // `maxBodyBytes`: ver `ParsedBody.framework` (corpo parseado pelo
  // `express.json()` é checado por Content-Length/tamanho cru; sem parser, o
  // AsterFlow lê o corpo contando bytes).
  const body = ParsedBody.framework(request, 'ExpressAdapter', () => ({
    body: request.body,
    rawBody: (request as { rawBody?: unknown }).rawBody,
    limit: instance.maxBodyBytes,
    drain: instance.getDrainOptions()
  }))
  const instance: AsterRequest<Runtime.Express> = new Ctor<Runtime.Express>(request, {
    getBody: (options) => body.getBody(options),
    getBodyStream: () => body.getBodyStream(),
    getBodySize: () => body.getBodySize(),
    getIp: () => request.socket?.remoteAddress,
    getProtocol: () => (request.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http',
    ...(output ? { getSignal: () => DisconnectSignal.from(output, request) } : {}),
    getHeaders: () => HeaderMap.flatten(request.headers),
    // Sem `rawHeaders` (request estrutural/mock): `AsterRequest` cai em `getHeaders()`.
    ...(request.rawHeaders ? { getRawHeaders: () => HeaderMap.pairs(request.rawHeaders) } : {}),
    getPathname: () => request.originalUrl || request.url || '/',
    getMethod: () => (request.method || 'GET').toUpperCase()
  })
  return instance
}
