import type { MethodKeys } from '@asterflow/router'
import type { Reminist } from 'reminist'

export type AnyReminist = Reminist<any, any>

/**
 * Contexto inicial concreto (não `AnyReminist`): um `any` nu no condicional de
 * `InferReministContext` colapsaria todo o contexto de rotas para `any`.
 */
export type DefaultReminist = Reminist<{}, MethodKeys[]>

export type InferReministContext<T> = T extends Reminist<infer C, any>
  ? C
  : never