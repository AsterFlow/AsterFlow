import type { Runtime } from '../types/runtime'
import { BodyAbortedError, BodyReadError, BodyTooLargeError } from '../controllers/BodyReadError'
import { Request as AsterRequest } from '../controllers/Request'
import type { BaseBodyOptions, BunServerAddress, RequestAbstract } from '../types/request'
import { BodyLimit, DEFAULT_MAX_BODY_BYTES } from '../utils/BodyLimit'
import { BodyParser } from '../utils/BodyParser'
import { startBodyTimeout } from '../utils/BodyTimeout'
import { HeaderMap } from '../utils/headers'
import { IncomingBody } from '../utils/IncomingBody'
import { requestTarget } from '../utils/RequestTarget'

/**
 * `AsterRequest` over a Fetch `Request` (Bun).
 *
 * @param request - Native request.
 * @param Ctor - Request class of the app (with mixins); default `Request`.
 * @param server - The `Bun.Server` that received the request; without it `getIp()` is `undefined`.
 */
export function createBunRequest(request: Request, Ctor: typeof AsterRequest = AsterRequest, server?: BunServerAddress): AsterRequest<Runtime.Bun> {
  if (!request) throw new Error('[BunAdapter] Request object is required')

  let bytes: Promise<Uint8Array> | undefined
  let size: number | undefined
  let claimed = false

  const readBytes = async (limit: number): Promise<Uint8Array> => {
    const declared = instance.getHeader('content-length')
    BodyLimit.checkDeclared(declared, limit)
    let stopTimeout!: () => void
    const expired = new Promise<never>((_, reject) => { stopTimeout = startBodyTimeout(instance.limits?.bodyTimeoutMs, reject) })
    try {
      // `request.body` materializes a `ReadableStream`, which is slow: it is only needed to
      // count the bytes of a body whose length was not declared.
      const read = declared !== undefined || limit === Infinity
        ? request.arrayBuffer().then((buffer) => new Uint8Array(buffer))
        : request.body ? BodyLimit.bytes(request.body, limit, instance.getDrainOptions()) : Promise.resolve(new Uint8Array())
      const value = await Promise.race([read, expired])
      // Only a hand-made `Request` can carry more than it declares.
      if (value.byteLength > limit) throw new BodyTooLargeError(limit)
      size = value.byteLength
      return value
    } catch (err) {
      throw BodyReadError.is(err) ? err : new BodyAbortedError(err)
    } finally {
      stopTimeout()
    }
  }

  const functions: RequestAbstract = {
    async getBody(options?: BaseBodyOptions): Promise<unknown> {
      const method = request.method
      // Fetch forbids a body on GET/HEAD: nothing to read.
      if (method === 'GET' || method === 'HEAD' || instance.getHeader('content-length') === '0') {
        size = 0
        return {}
      }
      if (claimed) throw new Error('The request body was already taken by getBodyStream(); call getBody() before it')
      if (!bytes && request.bodyUsed) return {}
      bytes ??= readBytes(options?.limit ?? instance.limits?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)
      return BodyParser.parse(await bytes, instance.getHeader('content-type'))
    },

    getBodySize: () => size,

    getBodyStream() {
      if (bytes) return IncomingBody.fromBuffer(bytes)
      if (claimed || request.bodyUsed || !request.body) return null
      claimed = true
      return request.body
    },

    getIp: () => server?.requestIP(request)?.address,

    getProtocol: () => request.url.startsWith('https:') ? 'https' : 'http',

    // Native to Bun: aborts when the client disconnects.
    getSignal: () => request.signal,

    // `toJSON()` (native, already lowercase) returns `set-cookie` as an array: joined with `', '`
    // like `HeaderMap.flatten` does on Node. It is a Bun extension: the standard `Headers` of
    // other runtimes goes through `HeaderMap.fromFetch`.
    getHeaders(): Record<string, string> {
      if (typeof request.headers.toJSON !== 'function') return HeaderMap.fromFetch(request.headers)
      const json = request.headers.toJSON()
      const cookies = json['set-cookie']
      if (cookies === undefined) return json
      const headers: Record<string, string> = json
      headers['set-cookie'] = cookies.join(', ')
      return headers
    },

    getPathname: () => requestTarget(request.url),

    // The Fetch `Request` already normalizes the method to uppercase.
    getMethod: () => request.method || 'GET'
  }

  const instance = new Ctor<Runtime.Bun>(request, functions)
  return instance
}
