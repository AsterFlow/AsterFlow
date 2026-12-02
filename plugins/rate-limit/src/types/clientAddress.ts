/** @file Types of the client address resolver (`ClientAddress`). */
import type { RateLimitProxyHeader } from './rateLimit'

/** Options of the client address resolver (`ClientAddress.resolve`). */
export interface ClientAddressOptions {
  /** `true`: trusts the whole proxy header list. Number: count of trusted proxies. */
  trustProxy: boolean | number
  /** IPv6 prefix used as the key (bits), or `false` for the whole address. */
  ipv6Subnet: number | false
  /** Default `'x-forwarded-for'`. */
  proxyHeader?: RateLimitProxyHeader
}
