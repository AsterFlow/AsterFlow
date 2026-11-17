import { randomBytes } from 'node:crypto'
import type { HookArgs, PluginLogger } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'
import type { AnyAsterflow } from 'asterflow'
import * as pkg from '../../package.json'
import type { HelmetOptions, HelmetRouteOptions } from '../types/helmet'
import { HelmetPolicy } from './HelmetPolicy'

type HelmetHookArgs = HookArgs<AnyAsterflow, HelmetOptions>

/** Estado de um app com o plugin, guardado no prototype do `AsterResponse` compilado do app. */
interface HelmetAppState {
  /** Opções do usuário, sem as chaves de `decorate` (cache das políticas). */
  readonly options: HelmetOptions
  readonly policy: HelmetPolicy
  readonly logger: PluginLogger
  /** Avisos já logados (uma vez por app). */
  readonly warned: Set<string>
  /**
   * Valores de rota inválidos já logados (objetos ou primitivos como `true` gravado via
   * `.extend()` em JS sem tipos); usam a política do app. As válidas ficam no cache de `HelmetPolicy.for`.
   */
  readonly invalid: Set<unknown>
}

/** Propriedade (não enumerável) do prototype compilado: uma leitura acha o estado do app. */
const STATE: unique symbol = Symbol('asterflow.helmet.state')
interface StatefulResponse {
  readonly [STATE]?: HelmetAppState
}

/**
 * Ligação entre o plugin e o core (interno, não exportado pelo pacote).
 *
 * - `register` (beforeInitialize): valida as políticas do app e das rotas
 *   (falha o `listen()`), loga avisos e associa o estado ao `AsterResponse` do app.
 * - `handle` (onRequest): liga o override `.helmet()` da rota à resposta.
 * - `policyOf`/`peekNonce` (mixin de `serialize`): o que gravar na resposta.
 */
export class HelmetRuntime {
  /**
   * Valores que o plugin coloca no contexto via `decorate` (fonte única: o
   * `index.ts` decora a partir daqui). Não são opções, então `register` os tira.
   */
  static readonly DECORATIONS = Object.freeze({ creator: 'Ashu11-A', version: pkg.version })

  /** Política da rota por resposta; `null` = `.helmet(false)`. */
  static readonly #routes = new WeakMap<object, HelmetPolicy | null>()
  static readonly #nonces = new WeakMap<object, string>()

  static register(app: AnyAsterflow, context: object, logger: PluginLogger): void {
    const options: HelmetOptions = Object.fromEntries(Object.entries(context).filter(([key]) => !Object.hasOwn(HelmetRuntime.DECORATIONS, key)))
    // Lança (e falha o `listen()`) se a config do app ou o `.helmet()` de alguma rota for inválido.
    const policy = HelmetPolicy.for(options)
    const state: HelmetAppState = { options, policy, logger, warned: new Set(), invalid: new Set() }
    HelmetRuntime.#warn(state, policy)
    // Compila (e põe no cache de `HelmetPolicy.for`) as rotas conhecidas: por requisição é um `WeakMap.get`.
    for (const entry of app.routes()) HelmetRuntime.#warn(state, HelmetPolicy.for(options, entry.route.extensions.helmet))
    // Os mixins são compilados antes do `beforeInitialize`: este é o prototype das respostas do app.
    Object.defineProperty(app.classes.get(AsterResponse).prototype, STATE, { value: state, configurable: true })
  }

  static handle({ router, response }: Pick<HelmetHookArgs, 'router' | 'response'>): void {
    if (!router) return
    const route = router.route.extensions.helmet
    if (route === undefined) return
    const state = HelmetRuntime.#stateOf(response)
    if (!state) return
    HelmetRuntime.#routes.set(response, HelmetRuntime.#policyFor(state, route, router.path))
  }

  /** Política aplicada a `response`: a da rota, senão a do app; `null` fora de um app com o plugin ou com `.helmet(false)`. */
  static policyOf(response: object): HelmetPolicy | null {
    const state = HelmetRuntime.#stateOf(response)
    if (!state) return null
    const route = HelmetRuntime.#routes.get(response)
    return route === undefined ? state.policy : route
  }

  /** Nonce da resposta, gerado (128 bits, CSPRNG) na primeira leitura. */
  static nonceOf(response: object): string {
    let nonce = HelmetRuntime.#nonces.get(response)
    if (nonce === undefined) {
      nonce = randomBytes(16).toString('base64')
      HelmetRuntime.#nonces.set(response, nonce)
    }
    return nonce
  }

  /** Nonce já gerado, sem criar um. */
  static peekNonce(response: object): string | undefined {
    return HelmetRuntime.#nonces.get(response)
  }

  static #stateOf(target: object): HelmetAppState | undefined {
    return (target as StatefulResponse)[STATE]
  }

  /**
   * Override da rota, em cache em `HelmetPolicy.for` (por objeto de opções). Uma
   * rota registrada após o `listen()` com opções inválidas loga uma vez e usa a
   * política do app (os cabeçalhos continuam saindo).
   */
  static #policyFor(state: HelmetAppState, route: HelmetRouteOptions, path: string): HelmetPolicy | null {
    if (state.invalid.has(route)) return state.policy
    try {
      const policy = HelmetPolicy.for(state.options, route)
      HelmetRuntime.#warn(state, policy)
      return policy
    } catch (error) {
      state.invalid.add(route)
      state.logger.error('Helmet: invalid route options; the app policy is used on this route', error, { Path: path })
      return state.policy
    }
  }

  static #warn(state: HelmetAppState, policy: HelmetPolicy | null): void {
    for (const warning of policy?.warnings ?? []) {
      if (state.warned.has(warning)) continue
      state.warned.add(warning)
      state.logger.warn(`Helmet: ${warning}`)
    }
  }
}
