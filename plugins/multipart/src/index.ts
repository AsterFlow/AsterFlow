import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/multipartExtension'
import { MultipartParser } from './controllers/MultipartParser'
import { MultipartRequest } from './controllers/MultipartRequest'
import './types/asterflow.d.ts'
import {
  DEFAULT_CONFIG,
  MultipartError,
  ErrorCodes,
  type MultipartConfig,
  type MultipartFields
} from './types/multipart'

export * from './controllers/MultipartParser'
export * from './controllers/MultipartRequest'
export * from './types/inferRequest'
export * from './types/mime'
export * from './types/multipart'

/**
 * Um parser por (config do plugin, schema da rota), criado na primeira requisição
 * e reutilizado: allow-lists e regras de campo são compiladas uma única vez.
 * `Parser` é a classe efetiva do app (`instance.classes`), que pode ter mixins.
 */
const parsers = new WeakMap<object, WeakMap<object, MultipartParser>>()
const NO_SCHEMA: MultipartFields = {}

function parserFor(Parser: typeof MultipartParser, config: MultipartConfig, schema: MultipartFields = NO_SCHEMA): MultipartParser {
  let byRoute = parsers.get(config)
  if (!byRoute) parsers.set(config, byRoute = new WeakMap())
  let parser = byRoute.get(schema)
  if (!parser) byRoute.set(schema, parser = new Parser(config, {}, schema))
  return parser
}

export const multipartPlugin = Plugin
  .create({ name: 'multipart' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<MultipartConfig>(DEFAULT_CONFIG)
  .mixin(MultipartRequest)
  .on('onRequest', async ({ instance, request, response, router, context, logger }) => {
    // Sem rota casada não há schema multipart a validar.
    const schema = router?.route.extensions.multipart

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
      const result = await parserFor(instance.classes.get(MultipartParser), context, schema).parse(request)

      logger.debug('Multipart request parsed', {
        Fields: result.metadata.fieldsCount,
        Files: result.metadata.filesCount,
        'Total Size': `${result.metadata.totalSize} bytes`,
        'Processing Time': `${result.metadata.processingTime}ms`
      })

      // Só os dados por requisição; os helpers (getFile, saveAll...) vêm do mixin `MultipartRequest`.
      request.extend({ body: result.fields, files: result.files, multipartMetadata: result.metadata })
    } catch (error) {
      const multipartError = error instanceof MultipartError
        ? error
        : new MultipartError(error instanceof Error ? error.message : 'Unknown error', ErrorCodes.PARSE_ERROR)

      logger.error('Failed to parse multipart request', multipartError)

      return multipartError.toResponse(response)
    }
  })
  .on('onResponse', async ({ request }) => {
    await request.cleanupMultipart?.()
  })

export default multipartPlugin
