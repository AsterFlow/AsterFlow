/**
 * Already normalized allowlist: exact origins (`scheme://host[:port]`) and patterns
 * (anchored).
 *
 * @internal
 */
export interface CsrfTrustedOrigins {
  /** Normalized exact origins (`scheme://host[:port]`). */
  readonly exact: ReadonlySet<string>
  /** Anchored patterns (`^(?:...)$`). */
  readonly patterns: readonly RegExp[]
}

/**
 * Default port per scheme (`'http:'` → `':80'`), used to normalize origins.
 *
 * @internal
 */
export type CsrfDefaultPorts = Readonly<Record<string, string>>
