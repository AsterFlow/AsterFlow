import type { OpenApiConfig, OpenApiHeaders, ResolvedOpenApiOptions } from '../types/openapi'

/**
 * Defaults e resolução da configuração. `resolve()` é a única fonte dos
 * defaults (o plugin registra `.config({})`): objetos aninhados (`info`,
 * `docs`) são completados campo a campo, com `??`, sempre em objetos novos.
 */
export class OpenApiOptions {
  /** Versão do Scalar fixada para builds reproduzíveis; sobrescreva com `docs.cdn`. */
  static readonly SCALAR_CDN = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.4/dist/browser/standalone.js'
  /** Subresource Integrity (sha384) do arquivo em `SCALAR_CDN`. */
  static readonly SCALAR_INTEGRITY = 'sha384-hwB9WroDTpZaI38gr+u9CXA6ksz5gUYgD2GxXazKl/agT1L2GWUiRFWGJYNiFu4Q'

  static readonly DEFAULTS = {
    enabled: true,
    jsonPath: '/openapi.json',
    docsPath: '/docs',
    errorResponses: true
  } as const satisfies OpenApiConfig

  /** Cabeçalhos padrão dos dois endpoints (OWASP Secure Headers). */
  static readonly DEFAULT_HEADERS: Readonly<OpenApiHeaders> = {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache'
  }

  /** Cabeçalhos padrão extras da página de docs (a CSP é montada pelo serviço). */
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
        // O hash embutido só vale para o arquivo fixado.
        integrity: docs.integrity ?? (cdn === OpenApiOptions.SCALAR_CDN ? OpenApiOptions.SCALAR_INTEGRITY : false),
        specUrl: docs.specUrl,
        nonce: docs.nonce,
        configuration: docs.configuration ?? {},
        headers: { ...docs.headers }
      },
      errorResponses: config.errorResponses ?? DEFAULTS.errorResponses,
      exclude: (config.exclude ?? []).map((pattern) => OpenApiOptions.#stateless(pattern)),
      convertSchema: config.convertSchema
    }
  }

  /** `g`/`y` tornam `RegExp.test` dependente de `lastIndex`: removidos. */
  static #stateless(pattern: string | RegExp): string | RegExp {
    if (typeof pattern === 'string' || !/[gy]/.test(pattern.flags)) return pattern
    return new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''))
  }

  /** `false` desativa; senão normaliza para `/x` sem barra final. */
  static #path(value: string | false | undefined, fallback: string): string | false {
    if (value === false) return false
    return OpenApiOptions.normalizePath(value ?? fallback)
  }

  /** `docs/` → `/docs`; `/` continua `/`. */
  static normalizePath(path: string): string {
    const trimmed = path.replace(/\/+$/, '')
    return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  }
}
