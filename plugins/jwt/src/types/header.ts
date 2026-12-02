/** Validation policy of the JOSE header (allowed `alg`, `typ` and `crit`). */
export interface JWTHeaderPolicy {
  /** Accepted `alg` values. */
  algorithms: ReadonlySet<string>
  /** Required `typ`, if any. */
  typ?: string
  /** Understood `crit` extensions (name → supported). */
  crit?: Readonly<Record<string, boolean>>
}
