import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { RateLimitOptions, RateLimitResult } from './rateLimit'

declare module '@asterflow/request' {
  interface AsterRequest {
    /** Resultado do rate limit desta requisição. Ausente quando a rota não é limitada. */
    rateLimit?: RateLimitResult
    /**
     * Zera a cota do cliente desta requisição (contador da política da rota).
     * Opcional: só existe nos requests de um app com o plugin, depois do `listen()`.
     */
    resetRateLimit?(): Promise<void>
  }
}

/** `.rateLimit(options | false)` no builder (some após `.handler(...)`, como os demais elos). */
declare module '@asterflow/router' {
  interface RouteExtensions {
    rateLimit?: RateLimitOptions | false
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Substitui a política global nesta rota (contador próprio), ou `false` para desligar. */
    rateLimit(options: RateLimitOptions | false): MethodClass<Props>
  }
}
