import { relative } from 'path'
import { stripRouteGroups } from '@asterflow/router'

export { stripRouteGroups }

/**
 * Transforms a file path into a robustly formatted URL route.
 *
 * Conventions:
 * - `users/index.ts`        -> `/users`
 * - `index.ts`              -> `/`
 * - `users/$id.ts`          -> `/users/:id`
 * - `(protected)/users.ts`  -> `/users` (route groups are ignored)
 */
export function transformPathToUrl(filePath: string, rootDir: string): string {
  const relativePath = relative(rootDir, filePath)
  let url = relativePath.replace(/\.(ts|js)$/, '')

  // Route groups are dropped before anything else, so `index.ts` inside a
  // group still resolves to the root path.
  url = stripRouteGroups(url)

  // users/index -> users
  if (url.endsWith('/index')) url = url.slice(0, -6)
  // index -> ''
  else if (url === 'index') url = ''

  // users/$id -> users/:id
  url = url.replace(/\$/g, ':')

  return `/${url}`
}
