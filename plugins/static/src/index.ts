import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import { DEFAULT_CONFIG } from './controllers/StaticConfig'
import { StaticServer } from './controllers/StaticServer'
import type { DotfilesPolicy, PrecompressedEncoding, StaticCacheOptions, StaticConfig } from './types/static'

export { StaticError } from './controllers/StaticError'
export type { StaticErrorCode } from './types/error'
// Imported by name (not `export type *`) so the .d.ts names the types instead of `import(".")`, which node16 cannot resolve.
export type { DotfilesPolicy, PrecompressedEncoding, StaticCacheOptions, StaticConfig }

/**
 * Serves files from a directory under a URL prefix, before routing.
 * Register it once per directory. `root` has no default: `app.use(staticPlugin)` without it does not compile.
 */
export const staticPlugin = Plugin
  .create({ name: 'static', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config(DEFAULT_CONFIG)
  .requires<Pick<StaticConfig, 'root'>>()
  /** Validates the config early (root is required) and warns about files that are not there. */
  .on('beforeInitialize', async ({ context, logger }) => {
    const server = StaticServer.for(context)
    for (const message of await server.warnings()) logger.warn(message, { Root: server.files.root })
  })
  /** A defined `router` means a route matched: the plugin does not answer 404/405/400 over it. */
  .on('onRequest', ({ request, response, router, context }) => {
    const server = StaticServer.for(context)
    // Outside the prefix: synchronous no-op (no promise allocated on the hot path).
    return server.owns(request.getPath()) ? server.handle(request, response, router !== undefined) : undefined
  })

export default staticPlugin
