/**
 * `request` of a route with `.jwt()`: `jwt` required, or `| undefined`
 * with `{ optional: true }`. `ExtendedRequest` (in `@asterflow/router`) omits the
 * ambient `jwt?` before intersecting this fragment.
 */
export type InferJWTRequestFragment<P, O> = {
  jwt: O extends { optional: true } ? P | undefined : P
}
