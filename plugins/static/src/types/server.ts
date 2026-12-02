import type { Stats } from 'node:fs'
import type { AnyAsterRequest } from '@asterflow/request'
import type { RequestHeaders } from './conditional'
import type { PrecompressedEncoding } from './static'

/** File actually served (variant included). */
export type Served = { path: string, stat: Stats }

/** Chosen variant (precompressed or original). */
export type ServedVariant = { file: Served, encoding?: PrecompressedEncoding }

/** Open descriptor and its stat. */
export type OpenedFile = { fd: number, stat: Stats }

/** What the server reads from the request (any `AsterRequest`, of any runtime). */
export type StaticRequest = Pick<AnyAsterRequest, 'getPath' | 'getSearch' | 'getMethod' | 'getHeaders'>

/** Representation whose status and headers are being prepared. */
export interface StaticPrepareOptions extends Omit<StaticSendOptions, 'method'> {
  /** File actually served (variant included). */
  filePath: string
  /** Stat of the open file. */
  stat: Stats
  /** Coding of the variant served. */
  encoding?: PrecompressedEncoding
}

/** Options of a static file send. */
export interface StaticSendOptions {
  /** HTTP method of the request. */
  method: string
  /** Request headers (conditionals, range, accept-encoding). */
  headers: RequestHeaders
  /** `true` = SPA file (never `immutable`). */
  fallback?: boolean
}
