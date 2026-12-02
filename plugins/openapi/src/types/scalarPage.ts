/** Options of the docs UI HTML page (Scalar). */
export interface ScalarPageOptions {
  /** Page title. */
  title: string
  /** URL of the Scalar script. */
  cdn: string
  /** URL of the OpenAPI JSON document. */
  specUrl: string
  /** Subresource Integrity of `cdn`; `false`/absent omits the attribute. */
  integrity?: string | false
  /** Configuration passed to Scalar. */
  configuration?: Record<string, unknown>
}
