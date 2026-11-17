// Metade runtime de `.jwt(options)`; os tipos (genéricos de payload e `optional`) estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { JWTRouteOptions } from '../types/jwt'
import { JWTScope } from './JWTScope'

MethodClass.prototype.jwt = function (this: MethodClass, options: JWTRouteOptions<object> = {}) {
  // Escopo inválido é erro de programação: falha na definição da rota.
  JWTScope.assertValid(options.scopes ?? [])
  return this.extend({ jwt: options })
} as MethodClass['jwt']
