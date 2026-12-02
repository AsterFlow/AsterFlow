import type { AsterRequest } from '@asterflow/request'

/** Reads the raw credential from the request (`undefined` when absent). */
export type AuthTokenReader = (request: AsterRequest) => string | undefined
