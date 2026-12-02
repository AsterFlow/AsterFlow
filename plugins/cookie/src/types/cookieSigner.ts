import type { KeyObject } from 'node:crypto'

/** HMAC keys derived from a `CookieSigner` secret: values without and with an embedded expiration. */
export interface SignerKeys {
  /** Key of the values signed without an expiration. */
  readonly plain: KeyObject
  /** Derived key (domain separation) of the values with an embedded expiration. */
  readonly expiring: KeyObject
}
