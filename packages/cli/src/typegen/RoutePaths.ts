// Path conventions used by the extractor (same as @asterflow/fs and the Router).
import { FsRoutes } from '@asterflow/fs'
import { relative } from 'path'

/** Path helpers of `RouteTypeExtractor` (fs fallback, Router prefix, params). */
export class RoutePaths {
  /** `true` when `file` is inside `dir`. */
  static isUnder(file: string, dir: string): boolean {
    const rel = relative(dir, file)
    return rel !== '' && !rel.startsWith('..') && !rel.startsWith('/')
  }

  /** Path derived from the file (`users/$id.ts` -> `/users/:id`), same as `asterflow generate`. */
  static fromFile(file: string, routesDir: string): string {
    return FsRoutes.pathToUrl(file, routesDir)
  }

  /** Joins prefix and sub-path like `Router.path()` (`'/admin'` + `'stats'` -> `/admin/stats`). */
  static join(prefix: string, sub: string): string {
    const cleanPrefix = FsRoutes.stripRouteGroups(prefix).replace(/\/+$/, '')
    const cleanSub = FsRoutes.stripRouteGroups(sub).replace(/^\/+|\/+$/g, '')
    if (!cleanSub) return cleanPrefix || '/'
    if (!cleanPrefix) return `/${cleanSub}`
    return `${cleanPrefix}/${cleanSub}`.replace(/\/{2,}/g, '/')
  }

  /** Names of the dynamic parameters (`/pets/:id` -> `['id']`). */
  static params(path: string): string[] {
    return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]!)
  }
}
