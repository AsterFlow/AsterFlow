import type { AnyAsterRequest, HookArgs, PluginLogger } from '@asterflow/plugin'
import type { AsterResponse } from '@asterflow/response'
import type { Method, MethodProps } from '@asterflow/router'
import type { AnyAsterflow, RouteEntry } from 'asterflow'
import type { CorsHeaders, CorsOptions } from '../types/cors'
import { CorsPolicy } from './CorsPolicy'

type CorsRouteEntry = RouteEntry<string, Method<MethodProps>>
type CorsHookArgs = HookArgs<AnyAsterflow, CorsOptions>

/**
 * Ligação entre o plugin e o core (interno, não exportado pelo pacote).
 *
 * - `register` (beforeInitialize): valida as políticas global e por rota e loga avisos.
 * - `handle` (onRequest): calcula os cabeçalhos da requisição (guardados por
 *   requisição) e responde o preflight antes do lookup/404.
 * - `finalize` (`onSend` com `{ final: true }`): único ponto que grava os
 *   cabeçalhos, na resposta realmente enviada (200/404/422/500 do core,
 *   curto-circuito de outro plugin, 500 que substitui um `onSend` que lançou,
 *   500 do adapter); recalcula se o `onRequest` do plugin não rodou.
 *
 * Cada instância guarda o estado de um app com o plugin (chaveada pela instância do app).
 */
export class CorsRuntime {
  static readonly #apps = new WeakMap<object, CorsRuntime>()
  /** Cabeçalhos já calculados por requisição; `null` = CORS desligado na rota. */
  static readonly #resolved = new WeakMap<object, CorsHeaders | null>()
  /** Recusa tudo: usada quando o `.cors()` de uma rota registrada após o `listen()` é inválido. */
  static readonly #DENY = new CorsPolicy({ ...CorsPolicy.DEFAULTS, origin: /^(?!)$/ })

  /** Avisos já logados (uma vez por app, mesmo vindos de políticas diferentes). */
  readonly #warned = new Set<string>()
  /** Políticas cujos avisos já foram vistos. */
  readonly #checked = new WeakSet<CorsPolicy>()
  /** Overrides de rota inválidos já reportados. */
  readonly #failed = new WeakSet<object>()

  private constructor(readonly options: CorsOptions, readonly logger: PluginLogger) {}

  static register(app: AnyAsterflow, options: CorsOptions, logger: PluginLogger): void {
    // Lança (e falha o `listen()`) se a config global ou o `.cors()` de alguma rota for inválido.
    const policies: (CorsPolicy | null)[] = [CorsPolicy.for(options)]
    for (const entry of app.routes()) policies.push(CorsPolicy.for(options, entry.route.extensions.cors))
    const state = new CorsRuntime(options, logger)
    CorsRuntime.#apps.set(app, state)
    for (const policy of policies) state.#warn(policy)
  }

  static async handle({ instance, request, response, router }: CorsHookArgs): Promise<AsterResponse | undefined> {
    const state = CorsRuntime.#apps.get(instance)
    if (!state) return
    const info = CorsPolicy.inspect(request)
    // O preflight usa a política da rota que o navegador vai chamar (`Access-Control-Request-Method`).
    const entry = info.preflight ? instance.findRoute(info.routeMethod, request.url.getPathname()) : router
    const policy = state.#policyFor(entry)
    if (!policy) {
      CorsRuntime.#resolved.set(request, null)
      return
    }
    CorsRuntime.#resolved.set(request, await policy.headers(info, state.logger))
    if (info.preflight && !policy.preflightContinue) {
      return policy.optionsSuccessStatus === 200 ? response.status(200).send('') : response.noContent(null)
    }
  }

  /** Grava os cabeçalhos da requisição na resposta final; recalcula se o `onRequest` do plugin não rodou. */
  static async finalize({ instance, request, response }: CorsHookArgs): Promise<AsterResponse> {
    const headers = CorsRuntime.#resolved.has(request)
      ? CorsRuntime.#resolved.get(request)
      : await CorsRuntime.#recompute(instance, request)
    if (headers) CorsPolicy.applyTo(response, headers)
    return response
  }

  static async #recompute(app: AnyAsterflow, request: AnyAsterRequest): Promise<CorsHeaders | null> {
    const state = CorsRuntime.#apps.get(app)
    if (!state) return null
    const info = CorsPolicy.inspect(request)
    const policy = state.#policyFor(app.findRoute(info.routeMethod, request.url.getPathname()))
    return policy && policy.headers(info, state.logger)
  }

  /** Política da rota; um `.cors()` inválido (rota registrada após o `listen()`) é logado uma vez e recusa tudo. */
  #policyFor(entry: CorsRouteEntry | undefined): CorsPolicy | null {
    const route = entry?.route.extensions.cors
    try {
      const policy = CorsPolicy.for(this.options, route)
      this.#warn(policy)
      return policy
    } catch (error) {
      const key = route || this.options
      if (!this.#failed.has(key)) {
        this.#failed.add(key)
        this.logger.error('CORS: invalid route options; cross-origin access is denied on this route', error, { Path: entry?.path })
      }
      return CorsRuntime.#DENY
    }
  }

  #warn(policy: CorsPolicy | null): void {
    if (!policy || this.#checked.has(policy)) return
    this.#checked.add(policy)
    for (const warning of policy.warnings) {
      if (this.#warned.has(warning)) continue
      this.#warned.add(warning)
      this.logger.warn(`CORS: ${warning}`)
    }
  }
}
