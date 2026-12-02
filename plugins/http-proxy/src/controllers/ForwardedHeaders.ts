import type { ForwardedInfo } from '../types/forwardedHeaders'

const NAMES: readonly string[] = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port']
const NAME_SET: ReadonlySet<string> = new Set(NAMES)

/** `X-Forwarded-*` (de facto) and `Forwarded` (RFC 7239). */
export class ForwardedHeaders {
  /** Static-only class; explicit so JSC counts the constructor as covered. */
  private constructor() {}

  /** Forwarding headers an untrusted client can forge. */
  static get NAMES(): readonly string[] {
    return NAMES
  }

  /** `true` for a forwarding header an untrusted client can forge (lowercase `name`). */
  static isForwarded(name: string): boolean {
    return NAME_SET.has(name)
  }

  /** Removes (in place) the received forwarding headers (RFC 7239 §8.1). */
  static strip(headers: Headers): Headers {
    for (const name of ForwardedHeaders.NAMES) headers.delete(name)
    return headers
  }

  /**
   * `X-Forwarded-For` appended, `X-Forwarded-Proto/Host` from the client.
   * Values already present (kept only with `trustForwarded`) come from the proxy
   * in front of the app, which saw the real client: they stay.
   */
  static applyXForwarded(headers: Headers, info: ForwardedInfo): void {
    if (info.ip !== undefined) {
      const previous = headers.get('x-forwarded-for')
      headers.set('x-forwarded-for', previous ? `${previous}, ${info.ip}` : info.ip)
    }
    if (info.proto !== undefined && !headers.has('x-forwarded-proto')) headers.set('x-forwarded-proto', info.proto)
    if (info.host !== undefined && !headers.has('x-forwarded-host')) headers.set('x-forwarded-host', info.host)
  }

  /** Appends a `for=;proto=;host=` element to the existing `Forwarded`. */
  static applyForwarded(headers: Headers, info: ForwardedInfo): void {
    const pairs = [`for=${ForwardedHeaders.node(info.ip)}`]
    if (info.proto !== undefined) pairs.push(`proto=${info.proto}`)
    if (info.host !== undefined) pairs.push(`host=${ForwardedHeaders.quote(info.host)}`)
    const element = pairs.join(';')
    const previous = headers.get('forwarded')
    headers.set('forwarded', previous ? `${previous}, ${element}` : element)
  }

  /** RFC 7239 §6 node: IPv6 in brackets and quotes; unknown becomes `unknown`. */
  static node(ip: string | undefined): string {
    if (ip === undefined || ip === '') return 'unknown'
    return ip.includes(':') ? `"[${ip}]"` : ip
  }

  /** `token` when possible, otherwise `quoted-string` (RFC 9110 §5.6.2 token, §5.6.4 quoted-string). */
  static quote(value: string): string {
    if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value)) return value
    return `"${value.replace(/(["\\])/g, '\\$1')}"`
  }
}
