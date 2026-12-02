import type { CsrfDefaults } from '../types/csrf'

/** Default values of the plugin config. */
export const DEFAULT_CSRF_CONFIG: CsrfDefaults = Object.freeze({
  mode: 'double-submit',
  header: 'x-csrf-token',
  bodyField: '_csrf',
  ignoredMethods: Object.freeze(['GET', 'HEAD', 'OPTIONS', 'TRACE']),
  trustedOrigins: Object.freeze([]),
  fetchMetadata: true,
  originCheck: 'lenient',
  sessionKey: '_csrf',
  tokenBytes: 32,
  maxBodyBytes: 1024 * 1024,
  mask: false
} satisfies CsrfDefaults)
