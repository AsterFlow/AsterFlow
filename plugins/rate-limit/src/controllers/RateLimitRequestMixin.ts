import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { RateLimiter } from './RateLimiter'

/**
 * Helper de rate limit no `Request`, adicionado por mixin **uma vez por app**.
 * Lê `this.rateLimit` (publicado pelo plugin no `onRequest`) e zera o contador
 * da política que o produziu — a da rota, se ela tiver `.rateLimit({...})`.
 */
@Mixin.target(AsterRequest, { name: 'RateLimitRequest' })
export class RateLimitRequestMixin extends Mixin.of(AsterRequest) {
  /**
   * Zera a cota do cliente desta requisição. Sem resultado (rota sem limite, `skip`), não faz nada;
   * lança se `rateLimit` não veio de um limiter (mesma regra de `RateLimiter.reset`).
   */
  async resetRateLimit(): Promise<void> {
    await RateLimiter.reset(this)
  }
}
