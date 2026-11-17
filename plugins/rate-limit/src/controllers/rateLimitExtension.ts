// Metade runtime de `.rateLimit(options | false)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { RateLimitOptions } from '../types/rateLimit'
import { RateLimitPolicy } from './RateLimitPolicy'

MethodClass.prototype.rateLimit = function (this: MethodClass, options: RateLimitOptions | false) {
  // Opções inválidas falham na definição da rota, não na primeira requisição.
  if (options !== false) RateLimitPolicy.validate(options)
  return this.extend({ rateLimit: options })
}
