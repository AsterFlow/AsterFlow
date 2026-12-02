import type { OpenApiConfig, OpenApiHeaders, ResolvedOpenApiOptions } from '../types/openapi'

/**
 * Defaults and resolution of the configuration. `resolve()` is the single source of the
 * defaults (the plugin registers `.config({})`): nested objects (`info`,
 * `docs`) are completed field by field, with `??`, always into new objects.
 */
export class OpenApiOptions {
  /** Scalar version pinned for reproducible builds; override it with `docs.cdn`. */
  static readonly SCALAR_CDN = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.4/dist/browser/standalone.js'
  /** Subresource Integrity (sha384) of the file in `SCALAR_CDN`. */
  static readonly SCALAR_INTEGRITY = 'sha384-hwB9WroDTpZaI38gr+u9CXA6ksz5gUYgD2GxXazKl/agT1L2GWUiRFWGJYNiFu4Q'

  static readonly DEFAULTS = {
    enabled: true,
    jsonPath: '/openapi.json',
    docsPath: '/docs',
    errorResponses: true,
    autoSecurity: true
  } as const satisfies OpenApiConfig

  /** Default headers of both endpoints (OWASP Secure Headers). */
  static readonly DEFAULT_HEADERS: Readonly<OpenApiHeaders> = {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache'
  }

  /** Extra default headers of the docs page (the CSP is built by the service). */
  static readonly DEFAULT_DOCS_HEADERS: Readonly<OpenApiHeaders> = {
    'Referrer-Policy': 'no-referrer'
  }

  static resolve(config: OpenApiConfig): ResolvedOpenApiOptions {
    const { DEFAULTS } = OpenApiOptions
    const info = { title: 'AsterFlow API', version: '1.0.0', ...config.info }
    const docs = config.docs ?? {}
    const cdn = docs.cdn ?? OpenApiOptions.SCALAR_CDN
    return {
      info,
      servers: config.servers?.map((server) => ({ ...server })),
      tags: (config.tags ?? []).map((tag) => ({ ...tag })),
      externalDocs: config.externalDocs,
      securitySchemes: { ...config.securitySchemes },
      security: config.security?.map((requirement) => ({ ...requirement })),
      middlewareSecurity: { ...config.middlewareSecurity },
      enabled: config.enabled ?? DEFAULTS.enabled,
      authorize: config.authorize,
      headers: { ...config.headers },
      jsonPath: OpenApiOptions.#path(config.jsonPath, DEFAULTS.jsonPath),
      docsPath: OpenApiOptions.#path(config.docsPath, DEFAULTS.docsPath),
      docs: {
        title: docs.title ?? info.title,
        cdn,
        // The embedded hash only applies to the pinned file.
        integrity: docs.integrity ?? (cdn === OpenApiOptions.SCALAR_CDN ? OpenApiOptions.SCALAR_INTEGRITY : false),
        specUrl: docs.specUrl,
        nonce: docs.nonce,
        configuration: docs.configuration ?? {},
        headers: { ...docs.headers }
      },
      errorResponses: config.errorResponses ?? DEFAULTS.errorResponses,
      exclude: (config.exclude ?? []).map((pattern) => OpenApiOptions.#stateless(pattern)),
      convertSchema: config.convertSchema,
      autoSecurity: config.autoSecurity ?? DEFAULTS.autoSecurity
    }
  }

  /** `g`/`y` make `RegExp.test` depend on `lastIndex`: removed. */
  static #stateless(pattern: string | RegExp): string | RegExp {
    if (typeof pattern === 'string' || !/[gy]/.test(pattern.flags)) return pattern
    return new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''))
  }

  /** `false` turns it off; otherwise normalizes to `/x` without a trailing slash. */
  static #path(value: string | false | undefined, fallback: string): string | false {
    if (value === false) return false
    return OpenApiOptions.normalizePath(value ?? fallback)
  }

  /** `docs/` → `/docs`; `/` stays `/`. */
  static normalizePath(path: string): string {
    const trimmed = path.replace(/\/+$/, '')
    return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  }
}
