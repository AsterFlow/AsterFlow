import type { ClassRegistry } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import type { CookieConfig, CookieOptions } from '../types/cookie'
import { CookieError } from './CookieError'
import type { CookieSigner } from './CookieSigner'
import { CookieStore } from './CookieStore'

/** Config resolvida de um app: o signer (se houver segredos) e os atributos padrão. */
export interface ResolvedCookieState {
  readonly signer?: CookieSigner
  readonly defaults: Readonly<CookieOptions>
}

/** O mínimo de um app AsterFlow que `CookieState.for` usa (`app.classes` e `app.plugin(name)`). */
export interface CookieStateHost {
  readonly classes: ClassRegistry
  plugin(name: string): Record<string, unknown> | undefined
}

/**
 * Estado por app que chega aos mixins. Mixins não recebem o contexto do plugin,
 * então o `beforeInitialize` associa o estado aos prototypes das classes
 * compiladas do app (únicas por app, pois este plugin sempre aplica mixins em
 * `AsterRequest` e `AsterResponse`). A busca percorre a cadeia de prototypes,
 * então subclasses também enxergam o estado.
 *
 * Somente leitura: `for`, `of`, `signer` e `requireSigner`. A escrita (`install`)
 * fica no `CookieStore` interno, que o pacote não exporta.
 */
export class CookieState {
  /** Nome do `cookiePlugin` (o mesmo de `Plugin.create({ name })`): fonte única para `for`. */
  static readonly PLUGIN_NAME = 'cookie'

  /**
   * Estado de `app` para outros plugins (ex.: `@asterflow/session` reusa o signer
   * e os defaults). `undefined` se o `cookiePlugin` não está registrado no app.
   * Chame a partir do `beforeInitialize` (mixins já compilados): se o hook do
   * `cookiePlugin` ainda não rodou, o estado é resolvido aqui com a config dele
   * (a mesma que o hook usaria), então a ordem de registro não importa.
   */
  static for(app: CookieStateHost): ResolvedCookieState | undefined {
    const config = app.plugin(CookieState.PLUGIN_NAME)
    if (!CookieState.#isConfig(config)) return undefined
    return CookieStore.bind(config, app.classes.get(AsterRequest).prototype, app.classes.get(AsterResponse).prototype)
  }

  /**
   * Guarda de forma: o core tipa `plugin(name)` como Record (coreRequest: lookup
   * tipado `app.plugin(pluginInstance)`). Todos os campos do `CookieConfig` são
   * opcionais, então basta ser objeto com `secrets`/`defaults` coerentes.
   */
  static #isConfig(value: unknown): value is CookieConfig {
    if (typeof value !== 'object' || value === null) return false
    const { secrets, defaults } = value as Partial<Record<keyof CookieConfig, unknown>>
    const secretsOk = secrets === undefined || typeof secrets === 'string' || Array.isArray(secrets)
    return secretsOk && (defaults === undefined || (typeof defaults === 'object' && defaults !== null))
  }

  /** Estado do app que criou `target`, ou `undefined` para objetos criados fora de um app. */
  static of(target: object): ResolvedCookieState | undefined {
    return CookieStore.state(target)
  }

  /** Signer do app de `target`; sem segredos configurados lança `SECRET_MISSING`. */
  static signer(target: object): CookieSigner {
    return CookieState.requireSigner(CookieState.of(target))
  }

  /**
   * Signer de um estado já resolvido (evita repetir a busca na cadeia de
   * prototypes); sem segredos lança `SECRET_MISSING`.
   */
  static requireSigner(state: ResolvedCookieState | undefined): CookieSigner {
    if (!state?.signer) throw new CookieError('Signed cookies require `secrets` in the cookie plugin config', 'SECRET_MISSING')
    return state.signer
  }
}
