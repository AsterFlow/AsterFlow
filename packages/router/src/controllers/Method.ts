// Builder da rota: `Method.type(...).use(...).schema(...).handler(...)`.
// Cada elo muta e devolve o mesmo objeto (não reaproveite um builder parcial
// entre rotas). A assinatura pública troca só o campo de `Props` que mudou.
// Pontos onde o compilador confia na assinatura pública (equivalem a um `as`):
// implementações que devolvem `unknown`, campos genéricos gravados via
// `Object.assign` e o construtor genérico de `Method` (`Props` vem do uso).
import type {
  DefaultMethodProps,
  FlattenUse,
  MethodHandler,
  MethodKeys,
  MethodOptions,
  MethodProps,
  NormalizeMethods,
  OptionsProps,
  RouteExtensions,
  UseInput
} from '../types/method'
import type { AnySchema } from '../types/schema'
import type { MergeProps } from '../types/utils'
import { stripRouteGroups } from '../utils/path'

export class MethodClass<const Props extends MethodProps = DefaultMethodProps> {
  static readonly ALL = 'all'
  static readonly GET = 'get'
  static readonly POST = 'post'
  static readonly PUT = 'put'
  static readonly DELETE = 'delete'
  static readonly OPTIONS = 'options'
  static readonly HEAD = 'head'
  static readonly PATCH = 'patch'

  /** Entrada estática: `Method.type(Method.POST)`; sem `.type()` o verbo é `GET`. */
  static type<const K extends MethodKeys | readonly MethodKeys[]>(key: K) {
    return new MethodClass().type(key)
  }

  path!: Props['path']
  methods!: Props['methods']
  middlewares!: Props['middlewares']
  name?: string
  /** Registros de plugins (`.extend()`), lidos como `route.extensions.multipart`. */
  readonly extensions: RouteExtensions = {}
  #schema?: AnySchema
  #handler?: MethodProps['handler']

  constructor({ path = '', name, methods = ['get'], use = [], schema }: MethodOptions = {}) {
    // Route groups (`(protected)`) são organizacionais: nunca vão para a URL.
    Object.assign(this, { path: stripRouteGroups(path), name, methods: [...methods], middlewares: [use].flat() })
    this.#schema = schema
  }

  type<const K extends MethodKeys | readonly MethodKeys[]>(key: K): MethodClass<MergeProps<Props, { methods: NormalizeMethods<K> }>>
  type(key: MethodKeys | readonly MethodKeys[]): unknown {
    return Object.assign(this, { methods: [key].flat() })
  }

  /** Acumula middlewares: `.use(mw)`, `.use([a, b])`, `.use(a, b)` e chamadas encadeadas. */
  use<const M extends readonly UseInput[]>(...middlewares: M): MethodClass<MergeProps<Props, { middlewares: [...Props['middlewares'], ...FlattenUse<M>] }>>
  use(...middlewares: UseInput[]): unknown {
    return Object.assign(this, { middlewares: [...this.middlewares, ...middlewares.flat()] })
  }

  schema<const S extends AnySchema>(schema: S): MethodClass<MergeProps<Props, { schema: S }>>
  schema(schema: AnySchema): unknown {
    this.#schema = schema
    return this
  }

  /** Primitiva dos plugins: `E` tipa o request do handler, `data` vai para `extensions`. */
  extend<E extends Record<string, unknown> = {}>(data?: RouteExtensions): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & E }>>
  extend(data?: RouteExtensions): unknown {
    Object.assign(this.extensions, data)
    return this
  }

  /** Path derivado do arquivo (`@asterflow/fs`), aplicado só se a rota não declarou um. */
  mount(path: string): void {
    if (!this.path) Object.assign(this, { path })
  }

  getSchema(): Props['schema'] | undefined
  getSchema(): unknown {
    return this.#schema
  }

  getHandler(): Props['handler']
  getHandler(): unknown {
    return this.#handler
  }

  /** Fecha a cadeia: devolve a visão finalizada, sem os builders. */
  handler<const H extends MethodHandler<Props>>(fn: H): Method<MergeProps<Props, { handler: H }>>
  handler(fn: (...args: never[]) => unknown): unknown {
    if (typeof fn !== 'function') throw new TypeError('Method.handler(...) espera uma função.')
    this.#handler = fn
    return this
  }
}

/**
 * Visão finalizada da rota (retorno de `.handler()`): esconde os builders
 * para a rota não ser reconfigurada. Em runtime continua sendo `MethodClass`.
 */
export type Method<Props extends MethodProps = DefaultMethodProps> = Pick<
  MethodClass<Props>,
  'path' | 'methods' | 'middlewares' | 'name' | 'extensions' | 'mount' | 'getSchema' | 'getHandler'
>

export const Method: Omit<typeof MethodClass, 'prototype'> & {
  new <const O extends MethodOptions = {}>(options?: O): MethodClass<OptionsProps<O>>
  readonly prototype: MethodClass
} = MethodClass
