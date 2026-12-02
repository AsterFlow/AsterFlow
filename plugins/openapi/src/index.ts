import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/openapiExtension'
import { OpenApiService } from './controllers/OpenApiService'
import './types/asterflow.d.ts'
/*
 * Explicit imports so the .d.ts emitter references './types/openapi' in the inferred type
 * of `openapiPlugin`, instead of `import("./index.ts")` auto-imports.
 */
/* eslint-disable @typescript-eslint/no-unused-vars */
import type {
  ExternalDocumentationObject,
  InfoObject,
  OpenApiAuthorize,
  OpenApiConfig,
  OpenApiDocsConfig,
  OpenApiHeaders,
  SchemaConvertHook,
  SecurityRequirementObject,
  SecuritySchemeObject,
  ServerObject,
  TagObject
} from './types/openapi'
/* eslint-enable @typescript-eslint/no-unused-vars */

export type { OpenApiService } from './controllers/OpenApiService'
export type * from './types/openapi'

export const openapiPlugin = Plugin
  .create({ name: 'openapi', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  // Defaults live in `OpenApiOptions.resolve` (single source); the context only carries what the user passed.
  .config<OpenApiConfig>({})
  .extends(({ instance, context, logger }) => ({ openapi: OpenApiService.attach(instance, context, logger) }))
  // Serves the JSON and the UI before routing: they do not become routes nor show up in the document.
  .on('onRequest', ({ request, response, context }) => OpenApiService.from(context)?.handle(request, response))

export default openapiPlugin
