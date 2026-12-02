import { relative, sep } from 'path'
import { stripRouteGroups } from '@asterflow/router'

export { stripRouteGroups }

/** Extensions of the files that can be routes. */
export const ROUTE_FILE_EXTENSION = /\.(?:ts|tsx|js|jsx)$/

/**
 * Transforms a file path into a robustly formatted URL route.
 *
 * Conventions:
 * - `users/index.ts`        -> `/users`
 * - `index.ts`              -> `/`
 * - `users/$id.ts`          -> `/users/:id`
 * - `(protected)/users.ts`  -> `/users` (route groups are ignored)
 * - `café/my page.ts`        -> `/caf%C3%A9/my%20page` (requests arrive percent-encoded)
 */
export function transformPathToUrl(filePath: string, rootDir: string): string {
  const relativePath = relative(rootDir, filePath)
  let url = relativePath.replace(ROUTE_FILE_EXTENSION, '').split(sep).join('/')

  // Route groups are dropped before anything else, so `index.ts` inside a
  // group still resolves to the root path.
  url = stripRouteGroups(url)

  // users/index -> users
  if (url.endsWith('/index')) url = url.slice(0, -6)
  // index -> ''
  else if (url === 'index') url = ''

  // users/$id -> users/:id
  url = url.replace(/\$/g, ':')

  return `/${url.split('/').map((segment) => /^[:[*]/.test(segment) ? segment : encodeURI(segment)).join('/')}`
}
