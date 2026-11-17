import { Mixin } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'
import { DEFAULT_COOKIE_OPTIONS, type CookieOptions, type CookieScope, type UnsignResult } from '../types/cookie'
import { CookieSerializer } from './CookieSerializer'
import { CookieState, type ResolvedCookieState } from './CookieState'
import { CookieStore, type CookieLine } from './CookieStore'

/** Data de expiração usada por `clearCookie`. */
const EPOCH = new Date(0)

/**
 * Helpers de `Set-Cookie` no `Response`, adicionados por mixin uma vez por app.
 *
 * O `setCookie` do core guarda só `nome -> valor` (uma entrada por nome). Por
 * isso o plugin grava linhas completas com o `appendHeader` do core (as mesmas
 * linhas de `appendCookie`), sem tocar em `response.context.cookies`. A chave é
 * nome + Domain + Path (RFC 6265 §4.1.1/§5.3 passo 11): o mesmo nome em escopos
 * diferentes gera várias linhas (ex.: logout no host e em `Domain=.example.com`);
 * o mesmo escopo substitui a linha anterior (removida de `headerLines` pela
 * identidade da tupla, sem afetar linhas de outros plugins).
 *
 * Acoplamento conhecido: usa o campo protected `headerLines` do `AsterResponse`
 * (splice/push). Enquanto o core não expõe `replaceHeaderLine`/`removeHeaderLine`
 * (coreRequest em .handoff/plugin-cookie.md), uma mudança nesse campo quebra a troca.
 *
 * Os auxiliares são `static #`: mixins copiam só os membros de instância para a
 * classe do app, então campos/métodos `#` de instância não existiriam lá.
 */
@Mixin.target(AsterResponse, { name: 'CookieResponse' })
export class CookieResponse extends Mixin.of(AsterResponse) {
  /** Define um cookie; `options` sobrescreve os defaults do plugin (chaves `undefined` são ignoradas). */
  cookie(name: string, value: string, options?: CookieOptions): this {
    CookieResponse.#write(this, name, value, CookieResponse.#resolve(this, options).options)
    return this
  }

  /**
   * Define um cookie assinado com o segredo primário. Com `maxAge`/`expires`
   * (da chamada ou dos defaults do plugin), a mesma validade (limitada a 400
   * dias) vai dentro da assinatura e é imposta no servidor. Sem `secrets` lança
   * `SECRET_MISSING`.
   */
  signedCookie(name: string, value: string, options?: CookieOptions): this {
    const { state, options: resolved } = CookieResponse.#resolve(this, options)
    const signer = CookieState.requireSigner(state)
    const maxAge = CookieSerializer.lifetime(resolved)
    CookieResponse.#write(this, name, signer.sign(name, value, maxAge === undefined ? undefined : { maxAge }), resolved)
    return this
  }

  /**
   * Reemite um cookie assinado verificado (ex.: `request.unsignCookie(name)` com
   * `rotated`) com o segredo primário, mantendo a validade restante: com
   * `expiresAt`, o novo cookie expira no mesmo instante (no navegador e no
   * servidor), ignorando `maxAge` dos defaults; sem `expiresAt` equivale a
   * `signedCookie` (um `maxAge` dos defaults ainda se aplica). Se `expiresAt` já
   * passou, limpa o cookie em vez de reemitir. Sem `secrets` lança `SECRET_MISSING`.
   */
  resignCookie(name: string, result: UnsignResult, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this {
    const { expiresAt } = result
    if (expiresAt === undefined) return this.signedCookie(name, result.value, options)
    if (expiresAt.getTime() <= Date.now()) return this.clearCookie(name, options)

    const { state, options: resolved } = CookieResponse.#resolve(this, options)
    // O mesmo instante no navegador (`Expires`) e sob o MAC (`expiresAt`); `maxAge` dos defaults não vale aqui.
    const lifetime: CookieOptions = { ...resolved, maxAge: undefined, expires: expiresAt }
    CookieResponse.#write(this, name, CookieState.requireSigner(state).sign(name, result.value, { expiresAt }), lifetime)
    return this
  }

  /**
   * Expira o cookie (`Max-Age=0` + `Expires` em 1970). `path`/`domain` devem ser os
   * do cookie original; para limpar vários escopos, chame uma vez por escopo.
   */
  clearCookie(name: string, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this {
    return this.cookie(name, '', { ...options, maxAge: 0, expires: EPOCH })
  }

  /**
   * Registra uma linha `Set-Cookie` já serializada (ex.: a do `@asterflow/session`)
   * no escopo nome + `scope.domain` + `scope.path`: substitui a linha anterior do
   * mesmo escopo, inclusive uma de `cookie`/`clearCookie`. `line` não é validada.
   */
  setCookieLine(name: string, line: string, scope?: CookieScope): this {
    const key = `${name};${scope?.domain?.toLowerCase().replace(/^\./, '') ?? ''};${CookieResponse.#scopePath(scope?.path)}`
    const lines = CookieStore.lines(this)
    const previous = lines.get(key)
    if (previous) {
      const index = this.headerLines.indexOf(previous)
      if (index !== -1) this.headerLines.splice(index, 1)
      lines.delete(key)
    }
    const entry: CookieLine = ['Set-Cookie', line]
    lines.set(key, entry)
    this.headerLines.push(entry)
    return this
  }

  /** Linhas `Set-Cookie` definidas pelo plugin nesta resposta (as ainda presentes), na ordem de envio. */
  getSetCookies(): string[] {
    const present = new Set(this.headerLines)
    return CookieStore.peekLines(this).filter((entry) => present.has(entry)).map(([, line]) => line)
  }

  /**
   * Path da chave de escopo: ausente, vazio ou sem `/` inicial são o mesmo
   * escopo, o default-path do navegador (RFC 6265 §5.2.4/§5.1.4). Não vira `/`:
   * o default-path depende da URL da requisição. (`cookie()` rejeita path vazio
   * ou relativo; só `setCookieLine` recebe esses escopos.)
   */
  static #scopePath(path: string | undefined): string {
    return path?.startsWith('/') ? path : ''
  }

  /** Estado do app (uma busca na cadeia de prototypes) e opções mescladas sobre os defaults. */
  static #resolve(response: object, options: CookieOptions | undefined): { state: ResolvedCookieState | undefined, options: CookieOptions } {
    const state = CookieState.of(response)
    return { state, options: CookieSerializer.mergeOptions(state?.defaults ?? DEFAULT_COOKIE_OPTIONS, options) }
  }

  /** Serializa com opções já resolvidas e registra a linha no escopo nome + Domain + Path. */
  static #write(response: CookieResponse, name: string, value: string, resolved: CookieOptions): void {
    response.setCookieLine(name, CookieSerializer.serialize(name, value, resolved), resolved)
  }
}
