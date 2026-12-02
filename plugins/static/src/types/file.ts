import type { Stats } from 'node:fs'
import type { DotfilesPolicy } from './static'

/** Regular file found (`'file'` variant of `StaticLookup`). */
export type StaticFileHit = { type: 'file', path: string, stat: Stats }

/** Result of resolving a URL path inside the root. */
export type StaticLookup =
  | StaticFileHit
  | { type: 'directory', segments: string[] }
  | { type: 'miss', segments: string[] }
  | { type: 'forbidden' }
  | { type: 'bad' }

/** Resolution options of `StaticFile`. */
export interface StaticFileOptions {
  /** Index files for directories; `false` turns it off. */
  index?: string[] | false
  /** Extensions tried when the path has no extension. */
  extensions?: string[] | false
  /** Dotfile policy. */
  dotfiles?: DotfilesPolicy
  /** Follows symlinks that leave the root. */
  followSymlinks?: boolean
}
