import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import { StaticServer } from './controllers/StaticServer'
import { DEFAULT_CONFIG } from './types/static'
// Importados só para o emissor de .d.ts: sem eles, o tipo inferido do plugin referencia
// `import(".").DotfilesPolicy`, que não resolve em ESM node16 (attw InternalResolutionError).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import type { DotfilesPolicy, PrecompressedEncoding } from './types/static'

export * from './controllers/MimeTypes'
export * from './controllers/StaticConditional'
export * from './controllers/StaticFile'
export * from './controllers/StaticRange'
export * from './controllers/StaticServer'
export * from './types/static'

export const staticPlugin = Plugin
  .create({ name: 'static' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config(DEFAULT_CONFIG)
  // `root` sem default: `app.use(staticPlugin)` sem ele é erro de compilação (checagem em runtime mantida).
  .requires<{ root: string }>()
  .on('beforeInitialize', async (_app, context, logger) => {
    // Valida a config cedo (root obrigatório) e avisa se o diretório não existe.
    const server = StaticServer.for(context)
    if (!await server.files.realRoot()) logger.warn('Static root does not exist; every request will miss', { Root: server.files.root })
    if (!server.config.fallthrough && server.prefix === '') {
      logger.warn('Static `fallthrough: false` with prefix `/`: requests that match no route get the static 404/405', { Root: server.files.root })
    }
  })
  // `router` definido = uma rota casou: o plugin não responde 404/405/400 por cima dela.
  .on('onRequest', async ({ request, response, router, context }) => StaticServer.for(context).handle(request, response, router !== undefined))

export default staticPlugin
