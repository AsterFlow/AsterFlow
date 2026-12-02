import type { StaticConfig } from '../types/static'

/** Default configuration values (except `root`). */
export const DEFAULT_CONFIG: Omit<StaticConfig, 'root'> = {
  prefix: '/',
  index: ['index.html'],
  extensions: false,
  dotfiles: 'ignore',
  followSymlinks: false,
  etag: true,
  lastModified: true,
  maxAge: 0,
  immutable: false,
  cacheControl: true,
  acceptRanges: true,
  precompressed: false,
  fallthrough: true,
  spa: false,
  spaCacheControl: 'no-cache'
}
