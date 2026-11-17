import { CallbackInfo } from './CallbackInfo'
import { Mixin, type AnyClass, type MixinOperation } from './Mixin'

type Fn = (this: unknown, ...args: unknown[]) => unknown
type Registered = { mixin: Mixin, owner: string, order: number }
type Op<K extends MixinOperation['kind']> = Extract<MixinOperation, { kind: K }> & { owner: string, priority: number }

export class MixinConflictError extends Error {
  // `name` atribuído no construtor, sem declarar o campo: um campo de classe (mesmo sem
  // inicializador) vira uma função sintética que o `bun --coverage` atribui à linha
  // seguinte (`export class ClassRegistry`, `DA:..,0`) e conta como nunca chamada.
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MixinConflictError'
  }
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function'

/**
 * Registro de mixins **de um app**. Cada app tem o seu: o mesmo `AsterResponse`
 * pode ser reescrito num app e intacto em outro.
 *
 * - `register()` aceita mixins até `lock()`; depois disso lança.
 * - `get(Base)` devolve a classe efetiva: a própria `Base` quando nenhum mixin a
 *   alcança (custo zero) ou uma subclasse compilada (uma vez, em cache).
 * - `upgrade(instancia)` troca o prototype de um objeto já criado (app, driver, logger).
 */
export class ClassRegistry {
  readonly #mixins: Registered[]
  readonly #compiled: Map<AnyClass, AnyClass>
  readonly #outputs: WeakSet<AnyClass>
  #locked: boolean
  #resolveContext: ((owner: string) => object | undefined) | undefined

  // Campos inicializados no construtor pelo mesmo motivo de `MixinConflictError` (o
  // inicializador de campos também vira uma função sintética sem hits na linha da classe).
  constructor() {
    this.#mixins = []
    this.#compiled = new Map()
    this.#outputs = new WeakSet()
    this.#locked = false
    this.#resolveContext = undefined
  }

  /**
   * Liga o registro ao app: `resolve(nome)` devolve o contexto do plugin
   * `nome`. O core chama isto no construtor do app; `Mixin.context()` lê.
   */
  bindContext(resolve: (owner: string) => object | undefined): void {
    this.#resolveContext = resolve
  }

  /** Contexto do plugin `owner` neste app (ver `bindContext`). */
  context(owner: string): object | undefined {
    return this.#resolveContext?.(owner)
  }

  get locked(): boolean {
    return this.#locked
  }

  get size(): number {
    return this.#mixins.length
  }

  register(value: Mixin | AnyClass, owner: string): void {
    if (this.#locked) throw new MixinConflictError(`Cannot register mixin from "${owner}": mixins are compiled on listen(); call use() before listen()`)
    const mixin = Mixin.from(value)
    // `once`: o mesmo mixin (mesmo plugin usado com duas configs) registra uma vez só. Vale
    // pela instância e também por (dono, nome, alvo): um `Mixin` recriado dentro de
    // `build(config)` com o mesmo nome conta como o mesmo.
    if (mixin.once && this.#mixins.some((registered) => ClassRegistry.#same(registered, mixin, owner))) return
    this.#mixins.push({ mixin, owner, order: this.#mixins.length })
  }

  /** Trava o registro e compila todos os alvos agora, para que conflitos apareçam no `listen()`. */
  lock(): void {
    this.#locked = true
    for (const { mixin } of this.#mixins) this.get(mixin.target)
  }

  /** Classe efetiva de `base` neste app. */
  // `C extends object` (e não `AnyClass`): preserva os genéricos da classe na inferência.
  get<C extends object>(target: C): C {
    const base = target as unknown as AnyClass
    const cached = this.#compiled.get(base)
    if (cached) return cached as unknown as C
    if (this.#outputs.has(base)) return target
    const applicable = this.#mixins.filter(({ mixin }) => base === mixin.target || base.prototype instanceof mixin.target)
    const effective = applicable.length === 0 ? base : this.#compile(base, applicable)
    this.#compiled.set(base, effective)
    this.#outputs.add(effective)
    return effective as unknown as C
  }

  /**
   * Insere a subclasse compilada na cadeia de prototypes de um objeto existente.
   * Objetos intermediários (ex.: o singleton `adapters.node` sob o driver do app)
   * são copiados, nunca alterados.
   */
  upgrade<T extends object>(instance: T): T {
    if (this.#mixins.length === 0) return instance
    const chain: object[] = []
    let proto = Object.getPrototypeOf(instance) as object | null
    while (proto && !Object.hasOwn(proto, 'constructor')) {
      chain.push(proto)
      proto = Object.getPrototypeOf(proto) as object | null
    }
    if (!proto) return instance

    const base = (proto as { constructor: AnyClass }).constructor
    const effective = this.get(base)
    if (effective === base) return instance

    let parent: object = effective.prototype as object
    for (const layer of chain.reverse()) parent = Object.create(parent, Object.getOwnPropertyDescriptors(layer)) as object
    Object.setPrototypeOf(instance, parent)
    return instance
  }

  #compile(base: AnyClass, registered: Registered[]): AnyClass {
    // Estável: prioridade desc, depois ordem de registro.
    const sorted = [...registered].sort((a, b) => b.mixin.priority - a.mixin.priority || a.order - b.order)
    const ops = sorted.flatMap(({ mixin, owner }) => mixin.operations.map((op) => ({ ...op, owner, priority: mixin.priority })))
    const of = <K extends MixinOperation['kind']>(kind: K) => ops.filter((op): op is Op<K> => op.kind === kind)

    // Construtor explícito: o implícito vira uma função sintética que o `bun --coverage`
    // atribui à linha de `export class ClassRegistry`.
    const Compiled = { [base.name]: class extends (base as new (...args: unknown[]) => object) {
      constructor(...args: unknown[]) { super(...args) }
    } }[base.name]!
    // Liga a classe ao registro (o app) para `Mixin.context(this, plugin)`.
    Object.defineProperty(Compiled, Mixin.REGISTRY, { value: this })
    const proto = Compiled.prototype as Record<PropertyKey, unknown>
    const method = (op: { method: string, owner: string }): Fn => {
      const current = proto[op.method]
      if (typeof current !== 'function') {
        throw new MixinConflictError(`Mixin from "${op.owner}" targets ${base.name}.${op.method}(), which does not exist`)
      }
      return current as Fn
    }

    // 1. overwrite: um vencedor por método.
    const overwrites = new Map<string, Op<'overwrite'>>()
    for (const op of of('overwrite')) {
      method(op)
      const previous = overwrites.get(op.method)
      if (previous?.priority === op.priority) {
        throw new MixinConflictError(`${base.name}.${op.method}() is overwritten by "${previous.owner}" and "${op.owner}" with the same priority (${op.priority})`)
      }
      if (!previous) overwrites.set(op.method, op)
    }
    for (const op of overwrites.values()) proto[op.method] = op.fn

    // 2. around: menor prioridade por dentro, maior por fora.
    for (const op of of('around').reverse()) {
      const inner = method(op)
      const fn = op.fn
      proto[op.method] = function (this: unknown, ...args: unknown[]) {
        return fn.call(this, (...next: unknown[]) => inner.apply(this, next), ...args)
      }
    }

    // 3. inject: before (prioridade desc) e after (prioridade asc) por método.
    // Sem `Map.groupBy`: o pacote suporta Node 20.
    const injects = new Map<string, Op<'inject'>[]>()
    for (const op of of('inject')) injects.set(op.method, [...injects.get(op.method) ?? [], op])
    for (const [name, list] of injects) {
      const original = method({ method: name, owner: list[0]!.owner })
      const before = list.filter((op) => op.at === 'before').map((op) => op.fn)
      const after = list.filter((op) => op.at === 'after').map((op) => op.fn).reverse()
      proto[name] = ClassRegistry.#inject(name, original, before, after)
    }

    // 4. accessor e 5. add.
    for (const op of of('accessor')) {
      const { field } = op
      Object.defineProperty(proto, op.property, {
        configurable: true,
        get(this: Record<string, unknown>) { return this[field] },
        set(this: Record<string, unknown>, value: unknown) { this[field] = value }
      })
    }
    for (const op of of('add')) {
      if (op.property in proto) {
        throw new MixinConflictError(`Mixin from "${op.owner}" adds ${base.name}.${String(op.property)}, which already exists (use overwrite)`)
      }
      Object.defineProperty(proto, op.property, op.descriptor)
    }

    return Compiled
  }

  static #same(registered: Registered, mixin: Mixin, owner: string): boolean {
    if (registered.mixin === mixin) return true
    return registered.mixin.once && registered.owner === owner && registered.mixin.name === mixin.name && registered.mixin.target === mixin.target
  }

  static #inject(name: string, original: Fn, before: Fn[], after: Fn[]): Fn {
    const runAfter = (self: unknown, info: CallbackInfo) => {
      for (const fn of after) fn.call(self, info)
      return info.returnValue
    }
    return function (this: unknown, ...args: unknown[]) {
      const info = new CallbackInfo(this as object, name, args)
      for (const fn of before) {
        fn.call(this, info)
        if (info.cancelled) return info.returnValue
      }
      const result = original.apply(this, info.args)
      if (after.length === 0) return result
      if (isThenable(result)) {
        return Promise.resolve(result).then((value) => {
          info.returnValue = value
          return runAfter(this, info)
        })
      }
      info.returnValue = result
      return runAfter(this, info)
    }
  }
}
