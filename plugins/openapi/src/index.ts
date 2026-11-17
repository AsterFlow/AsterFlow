import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/openapiExtension'
import { OpenApiService } from './controllers/OpenApiService'
import './types/asterflow.d.ts'
import type { OpenApiConfig } from './types/openapi'

export * from './controllers/OpenApiBuilder'
export * from './controllers/OpenApiOptions'
export * from './controllers/OpenApiService'
export * from './controllers/RoutePath'
export * from './controllers/ScalarPage'
export * from './controllers/SchemaConverter'
export type * from './types/openapi'

export const openapiPlugin = Plugin
  .create({ name: 'openapi' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  // Defaults ficam em `OpenApiOptions.resolve` (fonte única); o contexto só leva o que o usuário passou.
  .config<OpenApiConfig>({})
  .extends((app, context, logger) => ({ openapi: OpenApiService.attach(app, context, logger) }))
  // Serve o JSON e a UI antes do roteamento: não viram rotas nem aparecem no documento.
  .on('onRequest', ({ request, response, context }) => OpenApiService.from(context)?.handle(request, response))

export default openapiPlugin
