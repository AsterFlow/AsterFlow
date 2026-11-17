import type { Runtime } from '@asterflow/adapter'
import type { Server } from 'bun'
import { Request as AsterRequest } from '../controllers/Request'
import type { BaseBodyOptions, RequestAbstract } from '../types/request'
import { BodyLimit, BodyTooLargeError } from '../utils/BodyLimit'
import { IncomingBody } from '../utils/IncomingBody'

function parseText(text: string): unknown {
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * Creates an AsterFlow request adapter for Bun runtime
 * @param request - Native Bun Request object
 * @returns AsterRequest instance adapted for Bun
 * @throws Error if request is null or undefined
 */
/**
 * `Ctor`: classe efetiva de `Request` no app (mixins); padrão `Request`.
 * `server`: o `Bun.Server` que recebeu o pedido; sem ele `getIp()` devolve `undefined`.
 */
export function createBunRequest(request: Request, Ctor: typeof AsterRequest = AsterRequest, server?: Server<unknown>): AsterRequest<Runtime.Bun> {
  if (!request) {
    throw new Error('[BunAdapter] Request object is required')
  }

  let cachedBody: unknown = undefined
  let bodyRead = false
  // Com `maxBodyBytes`, o corpo original é lido direto (sem `clone()`, que
  // deixaria o outro ramo bufferizando o upload inteiro) e os bytes ficam
  // aqui para `getBodyStream()` reentregar.
  let bytes: Promise<Uint8Array> | undefined
  let size: number | undefined

  const fail = (error: unknown): never => {
    if (BodyTooLargeError.is(error)) throw error
    throw new Error(`[BunAdapter] Failed to read request body: ${error instanceof Error ? error.message : String(error)}`)
  }

  const readLimited = (limit: number): Promise<string> => {
    bytes ??= (async () => {
      if (!request.body) return new Uint8Array()
      if (request.bodyUsed) throw new Error('Body already used')
      return BodyLimit.bytes(request.body, limit, instance.getDrainOptions())
    })()
    return bytes.then((value) => {
      size = value.byteLength
      return new TextDecoder().decode(value)
    }, fail)
  }

  const functions: RequestAbstract = {
    async getBody(options?: BaseBodyOptions): Promise<unknown> {
      if (bodyRead) return cachedBody

      // Sem limite: lê um clone (o original segue legível) como texto, uma
      // vez só. Um corpo não-JSON resolve como texto, e o vazio vira `{}`.
      const limit = options?.limit ?? instance.maxBodyBytes
      BodyLimit.checkDeclared(request.headers.get('content-length') ?? undefined, limit)
      let text: string
      if (limit !== undefined) {
        text = await readLimited(limit)
      } else {
        try {
          text = await request.clone().text().catch(() => '')
        } catch (error) {
          // `clone()` lança quando o corpo original já foi consumido.
          return fail(error)
        }
      }

      size ??= Buffer.byteLength(text)
      cachedBody = parseText(text)
      bodyRead = true
      return cachedBody
    },

    getBodySize: () => size,

    // Sem limite, `getBody()` lê um clone: o corpo original segue disponível.
    getBodyStream: () => bytes ? IncomingBody.fromBuffer(bytes) : request.bodyUsed ? null : request.body,

    getIp: () => server?.requestIP(request)?.address,

    getProtocol: () => request.url.startsWith('https:') ? 'https' : 'http',

    // Nativo do Bun: aborta quando o cliente desconecta.
    getSignal: () => request.signal,

    getHeaders(): Record<string, string> {
      const headers: Record<string, string> = {}

      request.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })

      return headers
    },

    getPathname(): string {
      try {
        const url = new URL(request.url)
        return url.pathname + url.search
      } catch {
        return request.url || '/'
      }
    },

    getMethod(): string {
      return (request.method || 'GET').toUpperCase()
    }
  }

  const instance = new Ctor<Runtime.Bun>(request, functions)
  return instance
}