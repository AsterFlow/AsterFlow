import type { AuthInfo } from './auth'

/**
 * `request` de uma rota com `.auth()`: `user`/`auth` obrigatórios, ou
 * `| undefined` com `{ optional: true }`. `ExtendedRequest` omite os campos
 * ambientes antes de cruzar este fragmento.
 */
export type InferAuthRequestFragment<User, O> = O extends { optional: true }
  ? { user: User | undefined, auth: AuthInfo | undefined }
  : { user: User, auth: AuthInfo }
