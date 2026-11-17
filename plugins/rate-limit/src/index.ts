import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/rateLimitExtension'
import { RateLimiter } from './controllers/RateLimiter'
import { RateLimitPolicy } from './controllers/RateLimitPolicy'
import { RateLimitRequestMixin } from './controllers/RateLimitRequestMixin'
import './types/asterflow.d.ts'
import type { RateLimitConfig } from './types/rateLimit'

export * from './controllers/ClientAddress'
export * from './controllers/MemoryStore'
export * from './controllers/RateLimiter'
export * from './controllers/RateLimitHeaders'
export * from './controllers/RateLimitPolicy'
export * from './controllers/RateLimitRequestMixin'
export type * from './types/rateLimit'

/**
 * Rate limit por cliente (IP ou `keyGenerator`). Registre-o **depois** do
 * `cors` (o preflight não deve gastar cota), **depois** de plugins cujo
 * `onSend` troca a resposta (os headers vão na resposta final) e **antes** do
 * `multipart` (uma requisição recusada não paga o parsing do body).
 */
export const rateLimitPlugin = Plugin
  .create({ name: 'rate-limit' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<RateLimitConfig>(RateLimitPolicy.DEFAULTS)
  // `request.resetRateLimit()` (tipado), em vez do `plugins.rateLimiter` sem tipo no handler.
  .mixin(RateLimitRequestMixin)
  // Um limiter (e um MemoryStore padrão) por app; config inválida falha no `listen()`.
  .derive('rateLimiter', (context) => new RateLimiter(context))
  .on('onRequest', ({ request, response, router, context, logger }) => context.rateLimiter.handle({ request, response, router, logger }))
  // Headers no `onSend`: valem para a resposta que de fato sai (404, 422, 500, 429, respostas trocadas).
  .on('onSend', ({ request, response, context }) => context.rateLimiter.applyHeaders(request, response))

export default rateLimitPlugin
