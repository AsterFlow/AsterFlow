import type { Runtime } from '@asterflow/adapter'
import type { AsterRequest } from '@asterflow/request'

/** Requisição aceita pelo proxy (qualquer runtime); `getBody()` é `unknown`. */
export type ProxyRequest = AsterRequest<Runtime>

/** Logger mínimo usado pelo proxy (compatível com o `Logger` do core). */
export interface ProxyLogger {
  debug(message: string, details?: Record<string, unknown>): void
  warn(message: string, details?: Record<string, unknown>): void
  error(message: string, error?: unknown, details?: Record<string, unknown>): void
}

/** Contexto entregue aos hooks de reescrita de cabeçalhos. */
export interface ProxyContext {
  request: ProxyRequest
  /** URL final no upstream. */
  url: URL
  /** Alvo resolvido (origem + base path). */
  target: URL
  /** Prefixo removido do path (ausente em `.proxy()` e com `stripPrefix: false`). */
  prefix?: string
  /** Status do upstream (só em `rewriteResponseHeaders`). */
  status?: number
}

/**
 * Alvo do proxy. Uma string vira `{ target }`. Uma função é avaliada a cada
 * requisição; nesse caso `allowedHosts` é obrigatório (SSRF), a não ser que
 * `allowAnyHost: true` seja passado explicitamente.
 */
export type ProxyTargetValue = string | URL | ((request: ProxyRequest) => string | URL)

/** Reescrita de path: função ou mapa `regex -> substituição` (primeira que casar). */
export type PathRewrite = ((path: string, request: ProxyRequest) => string) | Record<string, string>

/** Opções de um alvo (sem o `target`). */
export interface ProxyOptions {
  /** Reescreve o path enviado ao upstream (depois de remover o prefixo). */
  rewrite?: PathRewrite
  /** Rotas por prefixo: remove o prefixo casado do path (padrão `true`). */
  stripPrefix?: boolean
  /** `false` (padrão) mantém o `Host` do cliente; `true` usa o host do alvo. */
  changeOrigin?: boolean
  /** `X-Forwarded-For/Proto/Host` (padrão `true`). */
  xForwarded?: boolean
  /**
   * Confia nos `X-Forwarded-*`/`Forwarded` recebidos e acrescenta a eles
   * (padrão `false`: são removidos, o cliente não pode forjar o IP).
   * Ligue só atrás de um proxy confiável.
   */
  trustForwarded?: boolean
  /** Cabeçalho `Forwarded` da RFC 7239 (padrão `false`). */
  forwarded?: boolean
  /** Pseudônimo deste proxy no cabeçalho `Via` (RFC 9110 §7.6.3). Desligado por padrão. */
  via?: string
  /** ms até os cabeçalhos do upstream chegarem; excedido vira 504 (padrão 30000, 0 desliga). */
  timeout?: number
  /** ms totais, incluindo o corpo da resposta; 0 (padrão) desliga. */
  proxyTimeout?: number
  /** Ajusta os cabeçalhos enviados ao upstream (muta ou devolve um novo `Headers`). */
  rewriteRequestHeaders?: (headers: Headers, context: ProxyContext) => Headers | void
  /** Ajusta os cabeçalhos devolvidos ao cliente (muta ou devolve um novo `Headers`). */
  rewriteResponseHeaders?: (headers: Headers, context: ProxyContext) => Headers | void
  /** Reescreve `Location`/`Content-Location` que apontam para o alvo (padrão `true`). */
  rewriteLocation?: boolean
  /**
   * Hosts aceitos quando `target` é uma função: `host` (qualquer porta) ou
   * `host:porta`. Comparados após normalizar com `URL` (caixa, porta padrão).
   */
  allowedHosts?: readonly string[]
  /** Com `target` função e sem `allowedHosts`, aceita qualquer host (inseguro; padrão `false` = 403). */
  allowAnyHost?: boolean
}

/** Alvo completo. */
export interface ProxyTarget extends ProxyOptions {
  target: ProxyTargetValue
}

/** Configuração do plugin. */
export interface HttpProxyConfig {
  /** Prefixo -> alvo. O prefixo mais longo vence; casa só em limite de segmento. */
  routes?: Record<string, string | ProxyTarget>
  /** Padrões aplicados a todo alvo (rotas e `.proxy()`). */
  defaults?: ProxyOptions
}

export const ProxyErrorCodes = {
  BAD_GATEWAY: 'PROXY_BAD_GATEWAY',
  GATEWAY_TIMEOUT: 'PROXY_GATEWAY_TIMEOUT',
  FORBIDDEN_TARGET: 'PROXY_FORBIDDEN_TARGET',
  BODY_CONSUMED: 'PROXY_BODY_CONSUMED'
} as const

export type ProxyErrorCode = typeof ProxyErrorCodes[keyof typeof ProxyErrorCodes]
