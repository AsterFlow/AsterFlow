import type { AnyAsterRequest } from '@asterflow/request'
import { DEFAULT_COOKIE_OPTIONS, type CookieConfig, type CookieLocals, type UnsignResult } from '../types/cookie'
import { CookieError } from './CookieError'
import { CookieParser } from './CookieParser'
import { CookieSerializer } from './CookieSerializer'
import { CookieSigner } from './CookieSigner'
import type { ResolvedCookieState } from './CookieState'

/** Linha `Set-Cookie` registrada em `headerLines` (a própria tupla: trocada por identidade). */
export type CookieLine = [string, string]

/**
 * Estado dos mixins: por app (prototypes das classes compiladas), por
 * requisição (`request.locals.cookie`) e por resposta (WeakMap: o `Response`
 * não tem `locals`; coreRequest `response.locals` em .handoff/plugin-cookie.md).
 *
 * @internal Usado só pelos mixins e pelo `cookiePlugin`; não é exportado pelo pacote.
 */
export class CookieStore {
  /** Estado de cada app, associado aos prototypes das classes compiladas dele. */
  static readonly #states = new WeakMap<object, ResolvedCookieState>()
  /** Linhas `Set-Cookie` do plugin por resposta, chaveadas por nome + domínio + path. */
  static readonly #lines = new WeakMap<object, Map<string, CookieLine>>()

  /**
   * Valida os segredos (falha no `listen()`, não na primeira requisição), mescla
   * os defaults e associa o estado aos prototypes informados. Fica fora do
   * `CookieState` exportado: código de fora do pacote não troca o signer de um app.
   * Um prototype já associado é rejeitado (`STATE_BOUND`), então nem uma segunda
   * chamada interna sobrescreve o estado de um app.
   */
  static install(config: CookieConfig, ...prototypes: object[]): ResolvedCookieState {
    if (prototypes.some((prototype) => CookieStore.#states.has(prototype))) {
      throw new CookieError('Cookie state is already bound to this class', 'STATE_BOUND')
    }
    const state: ResolvedCookieState = Object.freeze({
      signer: config.secrets === undefined ? undefined : new CookieSigner(config.secrets),
      defaults: Object.freeze(CookieSerializer.mergeOptions(DEFAULT_COOKIE_OPTIONS, config.defaults))
    })
    for (const prototype of prototypes) CookieStore.#states.set(prototype, state)
    return state
  }

  /**
   * Estado já associado a `request` (o prototype da classe compilada de request
   * do app) ou, na primeira chamada, `install` com `config`. Idempotente: o hook
   * do plugin e `CookieState.for` (outros plugins) podem rodar em qualquer ordem.
   */
  static bind(config: CookieConfig, request: object, response: object): ResolvedCookieState {
    return CookieStore.#states.get(request) ?? CookieStore.install(config, request, response)
  }

  /** Estado do app que criou `target` (percorre a cadeia de prototypes; subclasses também enxergam). */
  static state(target: object): ResolvedCookieState | undefined {
    for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
      const state = CookieStore.#states.get(proto)
      if (state) return state
    }
    return undefined
  }

  /** Cookies crus de `request`, parseados uma vez (resultado congelado). */
  static raw(request: AnyAsterRequest): Readonly<Record<string, string>> {
    const locals = CookieStore.#locals(request)
    locals.raw ??= CookieParser.parse(request.getHeaders().cookie)
    return locals.raw
  }

  /**
   * `unsign` em cache por requisição. `signer` (ou a função que o resolve) só é
   * usado quando o nome ainda não está no cache: um resultado em cache implica
   * que o signer já existia, e resolver o do app percorre a cadeia de prototypes.
   */
  static unsign(request: AnyAsterRequest, name: string, signer: CookieSigner | (() => CookieSigner)): UnsignResult | undefined {
    const locals = CookieStore.#locals(request)
    const cache = locals.unsigned ??= new Map()
    if (cache.has(name)) return cache.get(name)
    // Resolve antes de olhar o header: sem `secrets` lança `SECRET_MISSING` mesmo com o cookie ausente.
    const resolved = typeof signer === 'function' ? signer() : signer
    const raw = CookieStore.raw(request)[name]
    const result = raw === undefined ? undefined : resolved.unsign(name, raw)
    cache.set(name, result)
    return result
  }

  /** Linhas `Set-Cookie` pendentes de `response` (criadas no primeiro uso). */
  static lines(response: object): Map<string, CookieLine> {
    let lines = CookieStore.#lines.get(response)
    if (!lines) {
      lines = new Map()
      CookieStore.#lines.set(response, lines)
    }
    return lines
  }

  /** Linhas já registradas (sem criar o mapa), na ordem de registro. */
  static peekLines(response: object): CookieLine[] {
    return [...CookieStore.#lines.get(response)?.values() ?? []]
  }

  /** Estado do plugin em `request.locals.cookie` (criado no primeiro uso). */
  static #locals(request: AnyAsterRequest): CookieLocals {
    return request.locals.cookie ??= {}
  }
}
