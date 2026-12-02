import type { CsrfFailure } from './csrf'

/** Headers already read once from the request (`CsrfGuard`). @internal */
export type CsrfGuardHeaders = Readonly<Record<string, string>>

/** Sent value: absent, malformed/body not read, or the token. @internal */
export type CsrfSubmitted = { readonly value: string } | CsrfFailure | undefined
