/** Route module dynamically imported by {@link loadRoutesFromDir}. */
export interface RouteModule {
  /** Default export of the file (expected route; validated at runtime). */
  default?: unknown
}
