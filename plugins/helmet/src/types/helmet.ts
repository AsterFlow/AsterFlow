/** Cabeçalho pré-calculado: `[nome, valor]`. */
export type HelmetHeaderTuple = readonly [name: string, value: string]

/** Tokens do Referrer-Policy (https://www.w3.org/TR/referrer-policy/#referrer-policies). */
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
 * Tipo de `ContentSecurityPolicy.NONCE`. Um símbolo com marca (e não `unique symbol`):
 * `unique symbol` alarga para `symbol` ao ser guardado numa variável ou num literal sem
 * contexto, o que recusaria `const src = ["'self'", ContentSecurityPolicy.NONCE]`.
 */
export type CspNonceSource = symbol & { readonly __helmetCsp: 'nonce' }
/** Tipo de `ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC`. */
export type CspDisableDefaultSrc = symbol & { readonly __helmetCsp: 'disable-default-src' }

/** Uma fonte da CSP: texto (`"'self'"`, `'https:'`...) ou o marcador do nonce por resposta. */
export type CspSource = string | CspNonceSource

/**
 * Valor de uma diretiva: lista de fontes (qualquer iterável), uma string usada
 * como está, `null` (remove a diretiva) ou, só em `defaultSrc`,
 * `ContentSecurityPolicy.DANGEROUSLY_DISABLE_DEFAULT_SRC`.
 */
export type CspDirectiveValue =
  | Iterable<CspSource>
  | string
  | null
  | CspDisableDefaultSrc

/** Diretivas conhecidas da CSP3 (camelCase), para autocomplete. */
export type CspDirectiveName =
  | 'defaultSrc' | 'baseUri' | 'childSrc' | 'connectSrc' | 'fontSrc' | 'formAction' | 'frameAncestors'
  | 'frameSrc' | 'imgSrc' | 'manifestSrc' | 'mediaSrc' | 'objectSrc' | 'reportTo' | 'reportUri'
  | 'sandbox' | 'scriptSrc' | 'scriptSrcAttr' | 'scriptSrcElem' | 'styleSrc' | 'styleSrcAttr'
  | 'styleSrcElem' | 'upgradeInsecureRequests' | 'workerSrc' | 'requireTrustedTypesFor' | 'trustedTypes'

/** Kebab-case de `CspDirectiveName` (`scriptSrc` -> `'script-src'`). */
export type CspKebabDirectiveName<Name extends string = CspDirectiveName> =
  Name extends `${infer Head}${infer Tail}`
    ? `${Head extends Lowercase<Head> ? Head : `-${Lowercase<Head>}`}${CspKebabDirectiveName<Tail>}`
    : Name

/**
 * Diretivas em camelCase (`scriptSrc`) ou kebab-case (`'script-src'`). As
 * conhecidas têm autocomplete; outras (futuras) continuam aceitas.
 */
export type CspDirectives = Readonly<
  Partial<Record<CspDirectiveName | CspKebabDirectiveName, CspDirectiveValue>> & Record<string, CspDirectiveValue>
>

export interface ContentSecurityPolicyOptions {
  directives?: CspDirectives
  /** Parte dos defaults do helmet (padrão `true`); `false` começa de uma política vazia. */
  useDefaults?: boolean
  /** Envia `Content-Security-Policy-Report-Only` em vez da política aplicada. */
  reportOnly?: boolean
}

/**
 * RFC 6797. O cabeçalho sai em toda resposta (como no helmet); em HTTP sem TLS
 * ele é ignorado pelo navegador (RFC 6797 §7.2/§8.1), então termine o TLS na
 * frente do app.
 */
export interface StrictTransportSecurityOptions {
  /** Segundos inteiros (padrão 31536000, 1 ano); frações são truncadas, máximo `Number.MAX_SAFE_INTEGER`. */
  maxAge?: number
  /** Padrão `true`. */
  includeSubDomains?: boolean
  /** Padrão `false`; exige `maxAge >= 31536000` e `includeSubDomains` (hstspreload.org). */
  preload?: boolean
}

export interface XFrameOptionsOptions {
  /** Padrão `'sameorigin'` (`SAMEORIGIN`). Sem maiúsculas/minúsculas. */
  action?: 'deny' | 'sameorigin' | 'DENY' | 'SAMEORIGIN'
}

export interface ReferrerPolicyOptions {
  /** Padrão `'no-referrer'`; uma lista vira fallback separado por vírgula. */
  policy?: ReferrerPolicyToken | readonly ReferrerPolicyToken[]
}

export interface CrossOriginOpenerPolicyOptions {
  policy?: 'same-origin' | 'same-origin-allow-popups' | 'noopener-allow-popups' | 'unsafe-none'
}

export interface CrossOriginResourcePolicyOptions {
  policy?: 'same-origin' | 'same-site' | 'cross-origin'
}

export interface CrossOriginEmbedderPolicyOptions {
  policy?: 'require-corp' | 'credentialless' | 'unsafe-none'
}

export interface XDnsPrefetchControlOptions {
  /** Padrão `false` (`off`). */
  allow?: boolean
}

export interface XPermittedCrossDomainPoliciesOptions {
  permittedPolicies?: 'none' | 'master-only' | 'by-content-type' | 'all'
}

/** Item de uma allowlist do Permissions-Policy (`src` só vale no atributo `allow` do iframe, não aqui). */
export type PermissionsPolicyAllowItem = 'self' | '*' | `https://${string}` | `http://${string}`

/**
 * Permissions-Policy por feature: lista (vazia = ninguém), `'*'`/`true` (todos)
 * ou `false` (ninguém).
 */
export type PermissionsPolicyOptions = Readonly<Record<string, readonly PermissionsPolicyAllowItem[] | '*' | boolean>>

/**
 * Opções do plugin. Cada chave aceita `false` (desliga o cabeçalho), `true`
 * (defaults) ou um objeto. Os nomes seguem o helmet v8.
 */
export interface HelmetOptions {
  contentSecurityPolicy?: boolean | ContentSecurityPolicyOptions
  strictTransportSecurity?: boolean | StrictTransportSecurityOptions
  xContentTypeOptions?: boolean
  xFrameOptions?: boolean | XFrameOptionsOptions
  referrerPolicy?: boolean | ReferrerPolicyOptions
  crossOriginOpenerPolicy?: boolean | CrossOriginOpenerPolicyOptions
  crossOriginResourcePolicy?: boolean | CrossOriginResourcePolicyOptions
  /** Desligado por padrão; `true` = `require-corp`. */
  crossOriginEmbedderPolicy?: boolean | CrossOriginEmbedderPolicyOptions
  originAgentCluster?: boolean
  xDnsPrefetchControl?: boolean | XDnsPrefetchControlOptions
  xDownloadOptions?: boolean
  xPermittedCrossDomainPolicies?: boolean | XPermittedCrossDomainPoliciesOptions
  /** Desligado por padrão (não faz parte do helmet). */
  permissionsPolicy?: false | PermissionsPolicyOptions
  /** `true` (padrão) remove o `X-Powered-By`. */
  xPoweredBy?: boolean
  /** `true` (padrão) envia `X-XSS-Protection: 0`. */
  xXssProtection?: boolean
}

/** `.helmet(...)` numa rota: `false` desliga tudo nela; um objeto sobrescreve a config do app. */
export type HelmetRouteOptions = false | HelmetOptions
