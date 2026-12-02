import type { StaticErrorCode } from '../types/error'

/** Configuration error of the static plugin. */
export class StaticError extends Error {
  constructor(message: string, readonly code: StaticErrorCode) {
    super(message)
    this.name = 'StaticError'
  }
}
