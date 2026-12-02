import type { Busboy, BusboyConfig } from 'busboy'

/**
 * `busboy` is a CJS `export =` module (a callable function merged with a
 * namespace of types). Depending on the consuming project's `module`/
 * `moduleResolution` TS settings, `import * as busboyNS from 'busboy'`
 * either resolves directly to that callable, or to a bundler-style
 * `{ default: <callable> }` interop wrapper - the parser normalizes both shapes
 * to this single correctly-typed callable, working under either scheme.
 */
export type BusboyFactory = (config: BusboyConfig) => Busboy

/**
 * The minimal request shape the parser needs. `AsterRequest` satisfies this
 * structurally, so no dependency on `@asterflow/request`'s generics is needed here.
 */
export interface MultipartRequestLike {
  /** Raw request body (stream, buffer, etc.). */
  raw: unknown
  /** Request headers, with lowercase names. */
  getHeaders(): Record<string, string>
}

/** Precomputed rule of a field (allow-lists already as lowercase `Set`s). */
export interface FieldRule {
  /** Allowed MIME types (lowercase). */
  mimeTypes?: ReadonlySet<string>
  /** Allowed extensions (lowercase). */
  extensions?: ReadonlySet<string>
  /** Maximum file size in bytes. */
  maxSize?: number
  /** Whether the field accepts more than one file. */
  multiple: boolean
  /** Whether the field is required. */
  required: boolean
}

/** State of one `parse()` call. */
export interface ParseState {
  /** Whether the parse promise was already resolved/rejected. */
  settled: boolean
  /** Whether the parse failed. */
  failed: boolean
  /** Number of files received per field. */
  readonly fileCounts: Map<string, number>
  /** Temporary files written (deleted on failure). */
  readonly tempPaths: Set<string>
  /** Aborts the parse with the given error. */
  readonly fail: (error: unknown) => void
  /** Accounts for a received chunk. */
  readonly onChunk: (chunk: Buffer) => void
}
