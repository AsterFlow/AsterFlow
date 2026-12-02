import type { AuthInfo } from './auth'

/**
 * `request` of a route with `.auth()`: `user`/`auth` required, or
 * `| undefined` with `{ optional: true }`. `ExtendedRequest` omits the ambient
 * fields before intersecting this fragment.
 */
export type InferAuthRequestFragment<User, O> = O extends { optional: true }
  ? { user: User | undefined, auth: AuthInfo | undefined }
  : { user: User, auth: AuthInfo }
