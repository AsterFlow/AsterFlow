// Path conventions shared by `Method` and `Router`.

/**
 * Route group segment: a path segment wrapped in parentheses, e.g.
 * `(protected)`.
 *
 * Like Next.js, a group is purely organizational - it never shows up in the
 * URL. `/(protected)/users` and `/users` are the same route.
 */
const ROUTE_GROUP_SEGMENT = /^\([^/]*\)$/

/**
 * Removes every route group segment from a path.
 *
 * `(protected)/users/me` -> `users/me`
 * `users/(admin)/me`     -> `users/me`
 * `(a)/(b)/index`        -> `index`
 */
export function stripRouteGroups(path: string): string {
  if (!path.includes('(')) return path
  return path
    .split('/')
    .filter((segment) => !ROUTE_GROUP_SEGMENT.test(segment))
    .join('/')
}

/**
 * Joins a router prefix with a sub path, ignoring route groups on both
 * sides and normalizing duplicated slashes.
 *
 * `joinRoutePath('/users', 'me')`   -> `/users/me`
 * `joinRoutePath('/(app)', 'me')`   -> `/me`
 * `joinRoutePath('/users', '')`      -> `/users`
 */
export function joinRoutePath(prefix: string, subPath: string): string {
  const cleanPrefix = stripRouteGroups(prefix).replace(/\/+$/, '')
  const cleanSub = stripRouteGroups(subPath).replace(/^\/+|\/+$/g, '')

  if (!cleanSub) return cleanPrefix || '/'
  if (!cleanPrefix) return `/${cleanSub}`

  return `${cleanPrefix}/${cleanSub}`.replace(/\/{2,}/g, '/')
}
