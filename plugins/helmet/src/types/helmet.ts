/** Precomputed header: `[name, value]`. */
export type HelmetHeaderTuple = readonly [name: string, value: string]

/** Referrer-Policy tokens (https://www.w3.org/TR/referrer-policy/#referrer-policies). */
export type ReferrerPolicyToken =
  | 'no-referrer'
  | 'no-referrer-when-downgrade'
  | 'same-origin'
  | 'origin'
  | 'strict-origin'
  | 'origin-when-cross-origin'
  | 'strict-origin-when-cross-origin'
  | 'unsafe-url'
  | ''

/**
 * Type of `ContentSecurityPolicy.NONCE`. A branded symbol (rather than a `unique symbol`):
 * `unique symbol` widens to `symbol` when stored in a variable or in a literal without
 * context, which would reject `const src = ["'self'", ContentSecurityPolicy.NONCE]`.
 */
export type CspNonceSource = symbol & { readonly __helmetCsp: 'nonce' }
/** Type of `ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC`. */
export type CspDisableDefaultSrc = symbol & { readonly __helmetCsp: 'disable-default-src' }

/** A CSP source: text (`"'self'"`, `'https:'`...) or the per-response nonce marker. */
export type CspSource = string | CspNonceSource

/**
 * Value of a directive: list of sources (any iterable), a string used
 * as is, `null` (removes the directive) or, only in `defaultSrc`,
 * `ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC`.
 */
export type CspDirectiveValue =
  | Iterable<CspSource>
  | string
  | null
  | CspDisableDefaultSrc

/** Known CSP3 directives (camelCase), for autocomplete. */
export type CspDirectiveName =
  | 'defaultSrc' | 'baseUri' | 'childSrc' | 'connectSrc' | 'fontSrc' | 'formAction' | 'frameAncestors'
  | 'frameSrc' | 'imgSrc' | 'manifestSrc' | 'mediaSrc' | 'objectSrc' | 'reportTo' | 'reportUri'
  | 'sandbox' | 'scriptSrc' | 'scriptSrcAttr' | 'scriptSrcElem' | 'styleSrc' | 'styleSrcAttr'
  | 'styleSrcElem' | 'upgradeInsecureRequests' | 'workerSrc' | 'requireTrustedTypesFor' | 'trustedTypes'

/** Kebab-case of `CspDirectiveName` (`scriptSrc` -> `'script-src'`). */
export type CspKebabDirectiveName<Name extends string = CspDirectiveName> =
  Name extends `${infer Head}${infer Tail}`
    ? `${Head extends Lowercase<Head> ? Head : `-${Lowercase<Head>}`}${CspKebabDirectiveName<Tail>}`
    : Name

/**
 * Directives in camelCase (`scriptSrc`) or kebab-case (`'script-src'`). The
 * known ones have autocomplete; others (future ones) are still accepted.
 */
export type CspDirectives = Readonly<
  Partial<Record<CspDirectiveName | CspKebabDirectiveName, CspDirectiveValue>> & Record<string, CspDirectiveValue>
>

/** Options of the `Content-Security-Policy` header. */
export interface ContentSecurityPolicyOptions {
  /** Directives of the policy (merged over the defaults when `useDefaults`). */
  directives?: CspDirectives
  /** Starts from the helmet defaults (default `true`); `false` starts from an empty policy. */
  useDefaults?: boolean
  /** Sends `Content-Security-Policy-Report-Only` instead of the enforced policy. */
  reportOnly?: boolean
}

/**
 * RFC 6797. The header goes out on every response (as in helmet); over HTTP without TLS
 * the browser ignores it (RFC 6797 §7.2/§8.1), so terminate TLS in
 * front of the app.
 */
export interface StrictTransportSecurityOptions {
  /** Whole seconds (default 31536000, 1 year); fractions are truncated, maximum `Number.MAX_SAFE_INTEGER`. */
  maxAge?: number
  /** Default `true`. */
  includeSubDomains?: boolean
  /** Default `false`; requires `maxAge >= 31536000` and `includeSubDomains` (hstspreload.org). */
  preload?: boolean
}

/** Options of the `X-Frame-Options` header. */
export interface XFrameOptionsOptions {
  /** Default `'sameorigin'` (`SAMEORIGIN`). Case-insensitive. */
  action?: 'deny' | 'sameorigin' | 'DENY' | 'SAMEORIGIN'
}

/** Options of the `Referrer-Policy` header. */
export interface ReferrerPolicyOptions {
  /** Default `'no-referrer'`; a list becomes a comma-separated fallback. */
  policy?: ReferrerPolicyToken | readonly ReferrerPolicyToken[]
}

/** Options of the `Cross-Origin-Opener-Policy` header. */
export interface CrossOriginOpenerPolicyOptions {
  /** Header value. */
  policy?: 'same-origin' | 'same-origin-allow-popups' | 'noopener-allow-popups' | 'unsafe-none'
}

/** Options of the `Cross-Origin-Resource-Policy` header. */
export interface CrossOriginResourcePolicyOptions {
  /** Header value. */
  policy?: 'same-origin' | 'same-site' | 'cross-origin'
}

/** Options of the `Cross-Origin-Embedder-Policy` header. */
export interface CrossOriginEmbedderPolicyOptions {
  /** Header value. */
  policy?: 'require-corp' | 'credentialless' | 'unsafe-none'
}

/** Options of the `X-DNS-Prefetch-Control` header. */
export interface XDnsPrefetchControlOptions {
  /** Default `false` (`off`). */
  allow?: boolean
}

/** Options of the `X-Permitted-Cross-Domain-Policies` header. */
export interface XPermittedCrossDomainPoliciesOptions {
  /** Header value. */
  permittedPolicies?: 'none' | 'master-only' | 'by-content-type' | 'all'
}

/** Item of a Permissions-Policy allowlist (`src` only applies to the iframe `allow` attribute, not here). */
export type PermissionsPolicyAllowItem = 'self' | '*' | `https://${string}` | `http://${string}`

/**
 * Permissions-Policy per feature: list (empty = nobody), `'*'`/`true` (everyone)
 * or `false` (nobody).
 */
export type PermissionsPolicyOptions = Readonly<Record<string, readonly PermissionsPolicyAllowItem[] | '*' | boolean>>

/**
 * Plugin options. Each key accepts `false` (turns the header off), `true`
 * (defaults) or an object. The names follow helmet v8.
 */
export interface HelmetOptions {
  /** `Content-Security-Policy` header (default: the helmet defaults). */
  contentSecurityPolicy?: boolean | ContentSecurityPolicyOptions
  /** `Strict-Transport-Security` header. */
  strictTransportSecurity?: boolean | StrictTransportSecurityOptions
  /** `X-Content-Type-Options: nosniff`. */
  xContentTypeOptions?: boolean
  /** `X-Frame-Options` header. */
  xFrameOptions?: boolean | XFrameOptionsOptions
  /** `Referrer-Policy` header. */
  referrerPolicy?: boolean | ReferrerPolicyOptions
  /** `Cross-Origin-Opener-Policy` header. */
  crossOriginOpenerPolicy?: boolean | CrossOriginOpenerPolicyOptions
  /** `Cross-Origin-Resource-Policy` header. */
  crossOriginResourcePolicy?: boolean | CrossOriginResourcePolicyOptions
  /** Off by default; `true` = `require-corp`. */
  crossOriginEmbedderPolicy?: boolean | CrossOriginEmbedderPolicyOptions
  /** `Origin-Agent-Cluster: ?1`. */
  originAgentCluster?: boolean
  /** `X-DNS-Prefetch-Control` header. */
  xDnsPrefetchControl?: boolean | XDnsPrefetchControlOptions
  /** `X-Download-Options: noopen`. */
  xDownloadOptions?: boolean
  /** `X-Permitted-Cross-Domain-Policies` header. */
  xPermittedCrossDomainPolicies?: boolean | XPermittedCrossDomainPoliciesOptions
  /** Off by default (not part of helmet). */
  permissionsPolicy?: false | PermissionsPolicyOptions
  /** `true` (default) removes `X-Powered-By`. */
  xPoweredBy?: boolean
  /** `true` (default) sends `X-XSS-Protection: 0`. */
  xXssProtection?: boolean
}

/** `.helmet(...)` on a route: `false` turns everything off there; an object overrides the app config. */
export type HelmetRouteOptions = false | HelmetOptions
