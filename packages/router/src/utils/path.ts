// Path conventions shared by the route builders and the route table.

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
 * `/(a)`                 -> `/`
 */
export function stripRouteGroups(path: string): string {
  if (!path.includes('(')) return path
  const stripped = path
    .split('/')
    .filter((segment) => !ROUTE_GROUP_SEGMENT.test(segment))
    .join('/')
  return stripped === '' && path.startsWith('/') ? '/' : stripped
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

/**
 * Path of a route template as the tree takes it: without the query and without the values of an
 * `enum[a,b]`, which are checked when the params are parsed.
 *
 * `/posts/:status.enum[draft,live]?page` -> `/posts/:status.enum`
 */
export function treePath(template: string): string {
  return stripQuery(template).replace(/(\/[:[][^/]*?\.enum)\[[^\]/]*\]/g, '$1')
}

/**
 * Request target or route template without `?query` and `#fragment`. Runs on every
 * request: `charCodeAt`, no RegExp.
 */
export function stripQuery(target: string): string {
  for (let index = 0; index < target.length; index++) {
    const code = target.charCodeAt(index)
    if (code === 0x3F /* ? */ || code === 0x23 /* # */) return target.slice(0, index)
  }
  return target
}
