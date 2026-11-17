import { CookieParser, CookieSerializer, CookieSigner, type ResolvedCookieState } from '@asterflow/cookie'
import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import { DEFAULT_SESSION_CONFIG, DEFAULT_SESSION_COOKIE, type SessionConfig, type SessionCookieOptions, type SessionData, type SessionStore } from '../types/session'
import { MemoryStore } from './MemoryStore'
import { Session } from './Session'
import { SessionError } from './SessionError'
import { SessionIdGenerator } from './SessionIdGenerator'

/** Config resolvida de um app. */
export interface SessionState {
  readonly signer: CookieSigner
  readonly store: SessionStore<SessionData>
  readonly cookieName: string
  readonly cookie: Readonly<SessionCookieOptions>
  readonly idleTimeout: number
  readonly absoluteTimeout: number
  readonly rolling: boolean
  readonly saveUninitialized: boolean
  readonly saveOnError: boolean
  readonly generateId: () => string
  readonly validateId: (id: string) => boolean
}

/**
 * Contabilidade de persistência de uma requisição (fora da API pública de `Session`).
 * @internal
 */
interface Meta {
  readonly state: SessionState
  /** IDs a remover do store (expirados, regenerate, destroy). */
  readonly stale: string[]
  hadCookie: boolean
  rotated: boolean
  /**
   * Persistência já rodou: o caminho de erro do adapter (`send` que lança)
   * reexecuta todos os `onSend`, inclusive os `final`, sobre o 500 de fallback.
   */
  done: boolean
  /** Linha `Set-Cookie` decidida pela persistência; aplicada a cada resposta final. */
  line?: string
  /** Última resposta que recebeu `line` (evita duplicar quando o hook final reexecuta). */
  appliedTo?: AsterResponse
}

/**
 * Estado da sessão em `request.locals.session` (ver `types/asterflow.d.ts`).
 * @internal
 */
export type SessionLocals = Meta & { readonly session: Promise<Session<SessionData>> }

/**
 * Estado por app (prototypes das classes compiladas; o por requisição fica em
 * `request.locals.session`), mais a decisão de persistência do `onSend` final.
 */
export class SessionManager {
  static readonly #states = new WeakMap<object, SessionState>()
  static readonly #apps = new WeakMap<object, SessionState>()

  /**
   * Valida a config (falha no `listen()`). Com `cookie` (o estado do
   * `cookiePlugin`, via `CookieState.for(app)`): sem `secrets` próprios usa o
   * signer dele, e os defaults dele ficam sob `config.cookie` (a config da
   * sessão vence). Sem nenhum dos dois segredos lança `SECRET_MISSING`.
   */
  static resolve(config: SessionConfig = {}, cookie?: ResolvedCookieState): SessionState {
    const merged = { ...DEFAULT_SESSION_CONFIG, ...SessionManager.#defined(config) }
    const { secrets, idleTimeout, absoluteTimeout, cookieName } = merged
    const own = secrets !== undefined && secrets.length > 0
    const signer = own ? new CookieSigner(secrets) : cookie?.signer
    if (!signer) {
      throw new SessionError('The session plugin requires `secrets` (its own or the cookie plugin\'s)', 'SECRET_MISSING')
    }
    if (!Number.isSafeInteger(idleTimeout) || idleTimeout <= 0 || idleTimeout > CookieSerializer.MAX_AGE) {
      throw new SessionError(`Invalid idleTimeout: ${String(idleTimeout)}`, 'INVALID_OPTION')
    }
    if (!Number.isSafeInteger(absoluteTimeout) || absoluteTimeout < 0 || (absoluteTimeout > 0 && absoluteTimeout < idleTimeout)) {
      throw new SessionError(`Invalid absoluteTimeout: ${String(absoluteTimeout)} (0 or >= idleTimeout)`, 'INVALID_OPTION')
    }
    // `maxAge`/`expires` dos defaults do cookie não valem: a validade vem dos timeouts.
    const shared = { ...cookie?.defaults, maxAge: undefined, expires: undefined }
    const options = Object.freeze({ ...DEFAULT_SESSION_COOKIE, ...SessionManager.#defined(shared), ...SessionManager.#defined(merged.cookie ?? {}) })
    // Sonda: nome inválido, prefixos __Host-/__Secure- e SameSite=None sem Secure lançam `CookieError` aqui.
    CookieSerializer.serialize(cookieName, 'probe', { ...options, maxAge: idleTimeout })
    const generateId = merged.generateId ?? SessionIdGenerator.generate
    return Object.freeze({
      signer,
      store: merged.store ?? new MemoryStore<SessionData>(),
      cookieName,
      cookie: options,
      idleTimeout,
      absoluteTimeout,
      rolling: merged.rolling,
      saveUninitialized: merged.saveUninitialized,
      saveOnError: merged.saveOnError,
      generateId,
      validateId: merged.validateId ?? (generateId === SessionIdGenerator.generate ? SessionIdGenerator.isValid : SessionIdGenerator.isToken)
    })
  }

  /** @internal Associa o estado ao app e aos prototypes das classes compiladas dele. */
  static install(state: SessionState, app: object, ...prototypes: object[]): void {
    SessionManager.#apps.set(app, state)
    for (const prototype of prototypes) SessionManager.#states.set(prototype, state)
  }

  /** Fecha o store do app (hook `onClose`). */
  static async close(app: object): Promise<void> {
    await SessionManager.#apps.get(app)?.store.close?.()
  }

  /** Estado do app que criou `target` (percorre a cadeia de prototypes). */
  static of(target: object): SessionState | undefined {
    for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
      const state = SessionManager.#states.get(proto)
      if (state) return state
    }
    return undefined
  }

  /** Sessão da requisição, carregada uma vez (lazy: o store só é lido aqui). O tipo vem de `SessionData`. */
  static session(request: AnyAsterRequest): Promise<Session<SessionData>> {
    let pending = request.locals.session
    if (!pending) {
      const state = SessionManager.of(request)
      if (!state) return Promise.reject(new SessionError('The session plugin is not installed on this app', 'STATE_MISSING'))
      const meta: Meta = { state, stale: [], hadCookie: false, rotated: false, done: false }
      pending = Object.assign(meta, { session: SessionManager.#load(request, meta) })
      request.locals.session = pending
    }
    return pending.session
  }

  /**
   * @internal
   * Hook `onSend` final: persiste a sessão uma vez (nada se `session()` não foi
   * chamado) e grava o `Set-Cookie` na resposta que realmente sai, inclusive o
   * 500 que substitui um hook que lançou. Erros do store sobem (o core loga e
   * troca a resposta por 500, sem cookie).
   */
  static async finalize(request: AnyAsterRequest, response: AsterResponse): Promise<void> {
    const pending = request.locals.session
    if (!pending) return
    if (!pending.done) {
      pending.done = true
      await SessionManager.#persist(pending, response)
    }
    // Uma vez por resposta. Com o `cookiePlugin` no app, a linha entra no mapa de
    // escopos dele (nome + Domain + Path: um `response.cookie(sid)` do handler não
    // gera uma segunda linha); sozinho, `appendCookie` do core.
    const { line, state } = pending
    if (line && pending.appliedTo !== response) {
      pending.appliedTo = response
      if (response.setCookieLine) response.setCookieLine(state.cookieName, line, state.cookie)
      else response.appendCookie(line)
    }
  }

  static async #persist(pending: SessionLocals, response: AsterResponse): Promise<void> {
    // Falha no carregamento já virou o erro do handler.
    const session = await pending.session.catch(() => undefined)
    if (!session) return
    const { state, stale } = pending
    const { store } = state

    await Promise.all(stale.splice(0).map((id) => store.destroy(id)))

    if (session.isDestroyed) {
      if (pending.hadCookie) SessionManager.#clear(pending)
      return
    }

    const status = response.getStatus()
    if (status >= 500 && !state.saveOnError) {
      // ID antigo já removido (regenerate/expirado) e o novo não é salvo: o navegador descarta o cookie morto.
      if (pending.hadCookie && session.isNew) SessionManager.#clear(pending)
      return
    }

    const now = Date.now()
    const remaining = state.absoluteTimeout > 0 ? Math.floor((session.createdAt + state.absoluteTimeout * 1000 - now) / 1000) : Infinity
    // Max-Age e TTL nunca passam do prazo absoluto.
    const ttl = Math.max(1, Math.min(state.idleTimeout, remaining))
    const half = state.idleTimeout * 500
    // Inatividade: leituras também renovam, com throttle (só após metade da janela)
    // e só se o prazo avançar de fato (perto do prazo absoluto o TTL não cresce).
    const idle = !session.isNew && session.expiresAt - now < half && now + ttl * 1000 - session.expiresAt >= half
    const save = session.isModified || (session.isNew && state.saveUninitialized)
    const touch = !session.isNew && (state.rolling || session.isTouched || pending.rotated || idle)
    if (!save && !touch) {
      // Cookie inválido/expirado/desconhecido e nada salvo: limpa no navegador.
      if (pending.hadCookie && session.isNew) SessionManager.#clear(pending)
      return
    }

    const record = { data: session.toJSON(), createdAt: session.createdAt, expiresAt: now + ttl * 1000 }
    if (save) await store.set(session.id, record, ttl)
    else await store.touch(session.id, record, ttl)
    pending.line = CookieSerializer.serialize(state.cookieName, state.signer.sign(state.cookieName, session.id), { ...state.cookie, maxAge: ttl })
  }

  static async #load(request: AnyAsterRequest, pending: Meta): Promise<Session<SessionData>> {
    const { state } = pending
    const now = Date.now()
    const init = { generateId: state.generateId, onStale: (id: string) => pending.stale.push(id) }
    // Com o cookiePlugin no app, `getCookie` reusa o parse em cache dele (request.locals.cookie).
    const raw = request.getCookie ? request.getCookie(state.cookieName) : CookieParser.parse(request.getHeaders().cookie)[state.cookieName]
    if (raw !== undefined) {
      pending.hadCookie = true
      const result = state.signer.unsign(state.cookieName, raw)
      // Nunca adota um ID desconhecido pelo store (session fixation).
      if (result && state.validateId(result.value)) {
        const record = await state.store.get(result.value)
        if (record) {
          const expired = record.expiresAt <= now || (state.absoluteTimeout > 0 && record.createdAt + state.absoluteTimeout * 1000 <= now)
          if (!expired) {
            pending.rotated = result.rotated
            return new Session({ ...init, id: result.value, data: record.data, createdAt: record.createdAt, expiresAt: record.expiresAt, isNew: false })
          }
          pending.stale.push(result.value)
        }
      }
    }
    return new Session({ ...init, id: state.generateId(), data: {}, createdAt: now, expiresAt: now + state.idleTimeout * 1000, isNew: true })
  }

  static #clear(pending: Meta): void {
    const { state } = pending
    pending.line = CookieSerializer.serialize(state.cookieName, '', { ...state.cookie, maxAge: 0, expires: new Date(0) })
  }

  /** Remove chaves `undefined` (não sobrescrevem os defaults). */
  static #defined<T extends object>(value: T): Partial<T> {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>
  }
}
