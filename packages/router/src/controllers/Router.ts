// `Router`: agrupador com prefixo + middlewares herdados pelas rotas filhas.
// Uso: `const users = new Router({ path: '/users', use: [auth] })` e
// `export default users.type(Method.GET).handler(...)`.
import type { Responders } from '@asterflow/response'
import { MethodClass } from './Method'
import type { MethodKeys, NormalizeMethods, Route } from '../types/method'
import type { AnyMiddleware } from '../types/mindleware'
import type { AnyRouter, JoinRouterPath, NormalizeRouterPrefix, RouterOptions } from '../types/router'
import { joinRoutePath } from '../utils/path'

export class Router<
  const Prefix extends string = string,
  const Middlewares extends readonly AnyMiddleware[] = [],
  const Responder extends Responders = Responders,
> {
  name?: string
  description?: string
  readonly prefix!: NormalizeRouterPrefix<Prefix>
  readonly middlewares!: Middlewares
  /** Rotas criadas por `.type()`/`.path()`, registradas pelo core. */
  readonly routes: AnyRouter[] = []
  /** Rotas de `.path(sub)`: re-basadas quando o prefixo muda em `mount()`. */
  readonly #children: [route: MethodClass, sub: string][] = []

  constructor({ path, name, description, use }: RouterOptions<Prefix, Middlewares> = {}) {
    Object.assign(this, { name, description, middlewares: [use ?? []].flat() })
    this.#setPrefix(path ?? '')
  }

  /** Rota do grupo sem path próprio (com `@asterflow/fs`, o path vem do arquivo). */
  type<const K extends MethodKeys | readonly MethodKeys[]>(key: K): MethodClass<Route<{ methods: NormalizeMethods<K>, middlewares: Middlewares, responder: Responder }>>
  type(key: MethodKeys | readonly MethodKeys[]): unknown {
    const method = new MethodClass({ use: this.middlewares }).type(key)
    this.routes.push(method)
    return method
  }

  /** Rota em `prefixo/sub`, partindo de `GET`, com os middlewares do grupo. */
  path<const Sub extends string>(sub: Sub): MethodClass<Route<{ path: JoinRouterPath<Prefix, Sub>, middlewares: Middlewares, responder: Responder }>>
  path(sub: string): unknown {
    const method = new MethodClass({ path: joinRoutePath(this.prefix, sub), use: this.middlewares })
    this.routes.push(method)
    this.#children.push([method, sub])
    return method
  }

  /** Prefixo derivado do arquivo (`@asterflow/fs`), aplicado só se o grupo não declarou um. */
  mount(path: string): void {
    if (!this.prefix) this.#setPrefix(path)
  }

  #setPrefix(path: string) {
    Object.assign(this, { prefix: path && joinRoutePath(path, '') })
    for (const [route, sub] of this.#children) route.path = joinRoutePath(this.prefix, sub)
  }
}
