import { Plugin } from '@asterflow/plugin'
import type { AnyRouter } from '@asterflow/router'
import * as pkg from '../package.json'
import { isRoute, loadRoutesFromDir } from './utils/loader'

export * from './utils/codegen'
export * from './utils/format'
export * from './utils/glob'
export * from './utils/loader'

declare global {
  var __ASTERFLOW_ROUTES__: readonly AnyRouter[] | undefined
}

export const fsRoutingPlugin = Plugin
  .create({ name: 'fs-routing' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<{ routes?: readonly unknown[], path?: string }>({})
  .extends((instance, _context, log) => ({
    // Rota repetida (filho de um `Router` e export próprio) só regrava a mesma entrada.
    registerRoutes(routes: readonly unknown[]) {
      for (const route of routes) {
        if (isRoute(route)) instance.controller(route)
        else log.warn('Route Skipped: Invalid Entry', {
          'Exported Type': typeof route,
          Reason: 'An entry in the route list is not a Router/Method instance.',
          Solution: 'Check the route file\'s default export - if using a static manifest, re-run `asterflow generate`.'
        })
      }
    }
  }))
  .on('beforeInitialize', async (instance, context, log) => {
    if (context.path && context.routes) {
      log.warn('Ambiguous fs-routing Config', {
        Reason: 'Both `routes` and `path` were provided.',
        Solution: 'Pass only one: `path` for dynamic (dev) loading, or `routes` for a pre-generated static manifest. `path` will be used.'
      })
    }

    const routes = context.path
      ? await loadRoutesFromDir(context.path)
      : context.routes ?? globalThis.__ASTERFLOW_ROUTES__ ?? []

    instance.registerRoutes(routes)
  })

export default fsRoutingPlugin
