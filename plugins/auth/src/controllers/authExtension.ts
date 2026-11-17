// Metade runtime de `.auth(options)`; os tipos (genérico do usuário e `optional`) estão em `types/asterflow.d.ts`.
import { JWTScope } from '@asterflow/jwt'
import { MethodClass } from '@asterflow/router'
import type { AuthRouteOptions } from '../types/auth'

MethodClass.prototype.auth = function (this: MethodClass, options: AuthRouteOptions<never> = {}) {
  // Escopo inválido é erro de programação: falha na definição da rota.
  JWTScope.assertValid(options.scopes ?? [])
  return this.extend({ auth: options })
} as MethodClass['auth']
