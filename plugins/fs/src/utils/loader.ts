import { pathToFileURL } from 'url'
import { Method, RouteInspector, Router, type AnyRouter } from '@asterflow/router'
import { transformPathToUrl } from './format'
import { listRouteFiles } from './glob'
import type { RouteModule } from '../types/loader'

export const isRoute = (value: unknown): value is AnyRouter => value instanceof Router || value instanceof Method

/**
 * Imports each file of `routesDir` (dev use, without a bundle) and applies the path
 * derived from the file to the routes that did not declare one.
 */
export async function loadRoutesFromDir(routesDir: string): Promise<unknown[]> {
  const routes: unknown[] = []
  for (const file of await listRouteFiles(routesDir)) {
    const { default: route }: RouteModule = await import(pathToFileURL(file).href)
    if (route == null) continue
    if (isRoute(route)) RouteInspector.mount(route, transformPathToUrl(file, routesDir))
    routes.push(route)
  }
  return routes
}
