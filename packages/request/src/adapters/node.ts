import type { IncomingMessage, ServerResponse } from 'http'
import type { TLSSocket } from 'tls'
import type { Runtime } from '@asterflow/adapter'
import { Request as AsterRequest } from '../controllers/Request'
import type { BaseBodyOptions, RequestAbstract } from '../types/request'
import { HeaderMap } from '../utils/headers'
import { BodyLimit, BodyTooLargeError } from '../utils/BodyLimit'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { IncomingBody } from '../utils/IncomingBody'
import { ParsedBody } from '../utils/ParsedBody'

/** Configuração da leitura do corpo no adapter Node. */
export class NodeBody {
  /** Tempo máximo para ler o corpo em `getBody()` (ms). */
  static timeoutMs = 30000
}

/**
 * `AsterRequest` sobre o `IncomingMessage` do Node (lê e parseia o body sob demanda).
 *
 * Os bytes do corpo são lidos uma vez e guardados: `getBody()` repetido devolve
 * o mesmo valor e `getBodyStream()` depois de `getBody()` reentrega os bytes.
 * `getBodyStream()` antes de `getBody()` reivindica o stream; aí `getBody()`
 * resolve `{}` imediatamente.
 */
/**
 * `Ctor`: classe efetiva de `Request` no app (mixins); padrão `Request`.
 * `output`: o `ServerResponse` do pedido; com ele `request.signal` aborta quando o cliente desconecta.
 */
export function createNodeRequest(request: IncomingMessage, Ctor: typeof AsterRequest = AsterRequest, output?: ServerResponse): AsterRequest<Runtime.Node> {
  if (!request) throw new Error('[NodeAdapter] Request object is required')

  let raw: Promise<Buffer> | undefined
  let parsed: Promise<unknown> | undefined
  let size: number | undefined

  const readRaw = (limit: number | undefined): Promise<Buffer> => raw ??= new Promise<Buffer>((resolve, reject) => {
    // `maxBodyBytes` (definido pelo adapter): `Content-Length` acima do limite
    // falha sem ler; corpo chunked falha no primeiro chunk que passa dele. O
    // restante é descartado (`IncomingBody.drain`, com a drenagem do app) para o 413 ainda sair.
    const tooLarge = () => {
      drain()
      reject(new BodyTooLargeError(limit ?? 0))
    }
    try {
      BodyLimit.checkDeclared(request.headers['content-length'], limit)
    } catch {
      return tooLarge()
    }

    const chunks: Buffer[] = []
    let total = 0
    // Ao falhar (timeout ou erro) os listeners saem e o resto do corpo é
    // descartado: um cliente lento não segue enchendo `chunks`.
    const detach = () => {
      clearTimeout(timeout)
      request.off('data', onData)
      request.off('end', onEnd)
      request.off('error', onError)
    }
    const onData = (chunk: Buffer) => {
      total += chunk.length
      if (limit !== undefined && total > limit) {
        detach()
        return tooLarge()
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      detach()
      const bytes = Buffer.concat(chunks)
      size = bytes.byteLength
      resolve(bytes)
    }
    const onError = (err: Error) => {
      detach()
      drain()
      reject(new Error(`[NodeAdapter] Error reading request body: ${err.message}`))
    }
    const timeout = setTimeout(() => {
      detach()
      drain()
      reject(new Error(`[NodeAdapter] Request body read timeout (${NodeBody.timeoutMs / 1000}s)`))
    }, NodeBody.timeoutMs)
    timeout.unref?.()
    request.on('data', onData)
    request.on('end', onEnd)
    request.on('error', onError)
  })

  // Drenagem do app (`AsterFlowOptions.body`), lida na hora do 413.
  const drain = () => {
    const { cap, timeoutMs } = instance.getDrainOptions()
    IncomingBody.drain(request, cap, timeoutMs)
  }

  const parse = (bytes: Buffer): unknown => ParsedBody.parse(bytes, request.headers['content-type'] || '', 'NodeAdapter')

  const functions: RequestAbstract = {
    async getBody(options?: BaseBodyOptions): Promise<unknown> {
      if (parsed) return parsed
      if (!raw && IncomingBody.isConsumed(request)) return {}
      // Limite capturado aqui, de forma síncrona: `options.limit` ou `maxBodyBytes`.
      parsed = readRaw(options?.limit ?? instance.maxBodyBytes).then(parse)
      return parsed
    },
    getBodySize: () => size,
    getBodyStream: () => raw ? IncomingBody.fromBuffer(raw) : IncomingBody.stream(request, instance.getDrainOptions()),
    getProtocol: () => (request.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http',
    getIp: () => request.socket?.remoteAddress,
    ...(output ? { getSignal: () => DisconnectSignal.from(output, request) } : {}),
    getHeaders: () => HeaderMap.flatten(request.headers),
    // Sem `rawHeaders` (request estrutural/mock): `AsterRequest` cai em `getHeaders()`.
    ...(request.rawHeaders ? { getRawHeaders: () => HeaderMap.pairs(request.rawHeaders) } : {}),
    getPathname: () => request.url || '/',
    getMethod: () => (request.method || 'GET').toUpperCase()
  }

  const instance = new Ctor<Runtime.Node>(request, functions)
  return instance
}
