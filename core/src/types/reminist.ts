import type { MethodKeys } from '@asterflow/router'
import type { Reminist } from 'reminist'

/**
 * Any Reminist tree, with no constraint on its context or methods.
 *
 * `Reminist` is invariant in both parameters (the context and the method keys
 * appear in parameter and return positions of its methods), so no concrete type
 * (`object`, `unknown`, `never`, `readonly string[]`) accepts every tree: tried
 * and rejected with TS2344 on `AsterFlowDef`. `any` is the only type that does;
 * it is confined to this constraint alias and never reaches a value, since
 * every route type is inferred from the concrete tree.
 */
export type AnyReminist = Reminist<any, any>

/**
 * Concrete initial context (not `AnyReminist`): a bare `any` in the
 * `InferReministContext` conditional would collapse the whole route context to `any`.
 */
export type DefaultReminist = Reminist<{}, MethodKeys[]>

/**
 * Extracts the route context `C` of a `Reminist<C, ...>`.
 *
 * @typeParam T - A Reminist tree.
 */
export type InferReministContext<T> = T extends Reminist<infer C, MethodKeys[]>
  ? C
  : never