/**
 * Origin-form request target (path + query, without the fragment) of an absolute URL,
 * sliced without building a `URL`. Anything that is not an absolute `http(s)` URL is
 * returned as it is (`/users?page=2`, the `*` of `OPTIONS *`).
 *
 * @param url - `Request.url`, or the request target as received (RFC 9112 §3.2).
 * @returns The target, `'/'` for an empty one.
 */
export function requestTarget(url: string | undefined): string {
  if (!url) return '/'
  if (url.charCodeAt(0) === 47) return url
  // `Request.url` is always lowercase here; a raw request target may not be.
  if (!url.startsWith('http://') && !url.startsWith('https://') && !/^https?:\/\//i.test(url)) return url
  const hash = url.indexOf('#')
  const target = hash === -1 ? url : url.slice(0, hash)
  const path = target.indexOf('/', 8)
  if (path === -1) return query(target)
  // `http://host?next=/x`: the slash belongs to the query, the path is `/`.
  return target.lastIndexOf('?', path) === -1 ? target.slice(path) : query(target)
}

/** Target of a URL without a path. */
function query(url: string): string {
  const start = url.indexOf('?')
  return start === -1 ? '/' : `/${url.slice(start)}`
}
