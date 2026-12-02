import type { IncomingMessage } from 'node:http'
import type { AsterResponse } from '@asterflow/response'
import type { MultipartConfig, MultipartFields } from '../types/multipart'
import type { MultipartCleanupArgs, MultipartHookArgs } from '../types/multipartRuntime'
import { ErrorCodes, MultipartError } from './MultipartError'
import { MultipartParser } from './MultipartParser'

/**
 * Glue between the multipart plugin and the core (internal, not exported by the package).
 *
 * - `handle` (onRequest): parses `multipart/form-data` bodies and rejects
 *   non-multipart requests on routes that declare a multipart schema.
 * - `cleanup` (onFinal): removes the temporary files of the request, whatever was answered.
 */
export class MultipartRuntime {
  /**
   * One parser per (plugin config, route schema), created on the first request
   * and reused: allow-lists and field rules are compiled only once.
   */
  static readonly #parsers = new WeakMap<object, WeakMap<object, MultipartParser>>()
  /** Cache key of the routes without a multipart schema. */
  static readonly #NO_SCHEMA: MultipartFields = {}

  /**
   * Parses the request body when it is `multipart/form-data` and a route matched.
   *
   * @returns The error response when the body is not multipart on a route with a
   * schema or when parsing fails; otherwise `undefined` (the request goes on).
   */
  static async handle({ instance, request, response, router, context, logger }: MultipartHookArgs): Promise<AsterResponse | undefined> {
    // Nobody would read the upload: an unknown URL (404), a prefix answered by another plugin, or a route that streams its own body.
    if (!router || router.definition.extensions.rawBody) return
    const schema = router.definition.extensions.multipart

    const contentType = request.getHeaders()['content-type']
    const isMultipart = !!contentType && contentType.toLowerCase().includes('multipart/form-data')

    if (!isMultipart) {
      // A declared schema types getFile/getFiles as always-present, so reject
      // up front rather than let the handler run against a non-multipart body.
      if (schema) {
        return new MultipartError(
          'Expected a multipart/form-data request', ErrorCodes.PARSE_ERROR
        ).toResponse(response)
      }
      return
    }

    try {
      const result = await MultipartRuntime.#parserFor(instance.classes.get(MultipartParser), context, schema).parse(request)

      logger.debug('Multipart request parsed', {
        Fields: result.metadata.fieldsCount,
        Files: result.metadata.filesCount,
        'Total Size': `${result.metadata.totalSize} bytes`,
        'Processing Time': `${result.metadata.processingTime}ms`
      })

      // Only the per-request data; the helpers (getFile, saveAll...) come from the `MultipartRequest` mixin.
      request.extend({ body: result.fields, files: result.files, multipartMetadata: result.metadata })
    } catch (error) {
      const multipartError = error instanceof MultipartError
        ? error
        : new MultipartError(error instanceof Error ? error.message : 'Unknown error', ErrorCodes.PARSE_ERROR)

      // A rejected upload is the client's mistake: anyone could fill the error log with them.
      if (multipartError.status < 500 && multipartError === error) logger.debug('Multipart request rejected', { Code: multipartError.code, Reason: multipartError.message })
      else logger.error('Failed to parse multipart request', multipartError)

      // The rest of the upload is discarded while the answer is sent, and then the connection ends: it may never finish.
      if (MultipartRuntime.#isUnfinished(request.raw)) response.setHeader('Connection', 'close')
      return multipartError.toResponse(response)
    }
  }

  /** `true` while a Node message is still being received; the Bun server ends refused uploads by itself. */
  static #isUnfinished(raw: unknown): boolean {
    const message = raw as Partial<IncomingMessage> & { raw?: Partial<IncomingMessage> }
    return (message.raw ?? message).complete === false // Fastify keeps the message in `raw`.
  }

  /** Removes the temporary files written while parsing the request, if any. */
  static async cleanup({ request }: MultipartCleanupArgs): Promise<void> {
    await request.cleanupMultipart?.()
  }

  /**
   * Cached parser of a (config, schema) pair.
   * `Parser` is the app's effective class (`instance.classes`), which may have mixins.
   */
  static #parserFor(Parser: typeof MultipartParser, config: MultipartConfig, schema: MultipartFields = MultipartRuntime.#NO_SCHEMA): MultipartParser {
    let byRoute = MultipartRuntime.#parsers.get(config)
    if (!byRoute) MultipartRuntime.#parsers.set(config, byRoute = new WeakMap())
    let parser = byRoute.get(schema)
    if (!parser) byRoute.set(schema, parser = new Parser(config, {}, schema))
    return parser
  }
}
