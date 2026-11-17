import { pathToFileURL } from 'url'
import { Method, Router, type AnyRouter } from '@asterflow/router'
import { transformPathToUrl } from './format'
import { listRouteFiles } from './glob'

export const isRoute = (value: unknown): value is AnyRouter => value instanceof Router || value instanceof Method

/**
 * Importa cada arquivo de `routesDir` (uso em dev, sem bundle) e aplica o path
 * derivado do arquivo às rotas que não declararam um.
 */
export async function loadRoutesFromDir(routesDir: string): Promise<unknown[]> {
  const routes: unknown[] = []
  for (const file of await listRouteFiles(routesDir)) {
    const { default: route }: { default?: unknown } = await import(pathToFileURL(file).href)
    if (route == null) continue
    if (isRoute(route)) route.mount(transformPathToUrl(file, routesDir))
    routes.push(route)
  }
  return routes
}
