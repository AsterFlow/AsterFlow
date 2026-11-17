/**
 * `request` de uma rota com `.jwt()`: `jwt` obrigatório, ou `| undefined`
 * com `{ optional: true }`. `ExtendedRequest` (em `@asterflow/router`) omite o
 * `jwt?` ambiente antes de cruzar este fragmento.
 */
export type InferJWTRequestFragment<P, O> = {
  jwt: O extends { optional: true } ? P | undefined : P
}
