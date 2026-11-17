import { BodyLimit } from '../utils/BodyLimit'
import type { Runtime } from '@asterflow/adapter'
import type { FastifyRequest } from 'fastify'
import type { ServerResponse } from 'http'
import type { TLSSocket } from 'tls'
import { Request as AsterRequest } from '../controllers/Request'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { HeaderMap } from '../utils/headers'
import { ParsedBody } from '../utils/ParsedBody'

/**
 * `AsterRequest` sobre o request do Fastify (o body já vem parseado).
 *
 * `getBodyStream()` lê `request.raw` e é `null` quando o content-type parser
 * do Fastify já consumiu o corpo. Para streaming (proxy), troque os parsers
 * por um que não lê o payload: `removeAllContentTypeParsers()` e
 * `addContentTypeParser('*', (req, payload, done) => done(null))`.
 * `getIp()` é o endereço do socket (`request.raw.socket.remoteAddress`), como
 * nos outros adapters; o `request.ip` do Fastify (que segue o `trustProxy`)
 * continua em `asterRequest.raw.ip` para quem quiser essa política.
 */
/**
 * `Ctor`: classe efetiva de `Request` no app (mixins); padrão `Request`.
 * `output`: o `reply.raw`; com ele `request.signal` aborta quando o cliente desconecta.
 */
export function createFastifyRequest(request: FastifyRequest, Ctor: typeof AsterRequest = AsterRequest, output?: ServerResponse): AsterRequest<Runtime.Fastify> {
  if (!request) throw new Error('[FastifyAdapter] Request object is required')

  // `maxBodyBytes`: ver `ParsedBody.framework`. O adapter também passa o
  // limite como `bodyLimit` da rota, para o parser do Fastify recusar antes.
  const body = request.raw
    ? ParsedBody.framework(request.raw, 'FastifyAdapter', () => ({ body: request.body ?? undefined, limit: instance.maxBodyBytes, drain: instance.getDrainOptions() }))
    : undefined
  const instance: AsterRequest<Runtime.Fastify> = new Ctor<Runtime.Fastify>(request, {
    // Com `request.raw` (Fastify real), `ParsedBody.framework` confere o
    // `Content-Length` declarado contra `maxBodyBytes` também para corpos que
    // o Fastify já parseou, como no Express.
    getBody: async (options): Promise<unknown> => {
      if (body) return body.getBody(options)
      // Estrutural: confere o `Content-Length` declarado contra o limite.
      BodyLimit.checkDeclared(HeaderMap.flatten(request.headers)['content-length'], options?.limit ?? instance.maxBodyBytes, { perCall: options?.limit !== undefined })
      return request.body ?? {}
    },
    getBodyStream: () => body ? body.getBodyStream() : null,
    // Sem `raw` (request estrutural): só o tamanho de um corpo `string`/`Buffer`.
    // O `Content-Length` declarado é conferido em `getBody()`.
    getBodySize: () => body ? body.getBodySize() : ParsedBody.sizeOf(request.body),
    getIp: () => request.raw?.socket?.remoteAddress,
    getProtocol: () => (request.raw?.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http',
    ...(output ? { getSignal: () => DisconnectSignal.from(output, request.raw) } : {}),
    getHeaders: () => HeaderMap.flatten(request.headers),
    // Sem `rawHeaders` (request estrutural/mock): `AsterRequest` cai em `getHeaders()`.
    ...(request.raw?.rawHeaders ? { getRawHeaders: () => HeaderMap.pairs(request.raw.rawHeaders) } : {}),
    getPathname: () => request.url || '/',
    getMethod: () => (request.method || 'GET').toUpperCase()
  })
  return instance
}
