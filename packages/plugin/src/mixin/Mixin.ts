import { CallbackInfo } from './CallbackInfo'
import type { InferPluginContext } from '../types/plugin'

/** Qualquer classe (inclusive abstrata). */
export type AnyClass<T = any> = abstract new (...args: any[]) => T

/** Nomes de métodos públicos de `T`; `string & {}` libera `protected`/`private` (não aparecem em `keyof`). */
export type MethodName<T> = { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T] & string | (string & {})

type Fn = (...args: unknown[]) => unknown
/** Qualquer método decorado (parâmetros contravariantes aceitam qualquer assinatura). */
type DecoratedMethod = (...args: never[]) => unknown
type ArgsOf<T, M> = M extends keyof T ? T[M] extends (...args: infer A) => unknown ? A : unknown[] : unknown[]
type ReturnOf<T, M> = M extends keyof T ? T[M] extends (...args: never[]) => infer R ? R : unknown : unknown

export type InjectAt = 'before' | 'after'

export interface MixinOptions {
  /** Ordem entre mixins do mesmo alvo (padrão 1000): maior fica por fora no `around`, roda primeiro no `before` e por último no `after`. */
  priority?: number
  /** Nome usado nas mensagens de erro (padrão: nome da classe do mixin ou do alvo). */
  name?: string
  /**
   * Registra uma vez por app: o mesmo mixin (mesma instância) vindo de outro
   * `use()` (ex.: o mesmo plugin com duas configs) é ignorado em vez de virar
   * `MixinConflictError`. Um mixin recriado em `build(config)` também conta como
   * o mesmo quando ambos têm `once`, o mesmo plugin dono, o mesmo `name` e o
   * mesmo alvo. Padrão `false` (o registro repetido conflita, como antes).
   */
  once?: boolean
}

/** Operações de um mixin. `member` é o membro da classe-mixin que a declarou (decorators). */
export type MixinOperation = { member?: PropertyKey } & (
  | { kind: 'overwrite', method: string, fn: Fn }
  | { kind: 'around', method: string, fn: Fn }
  | { kind: 'inject', method: string, at: InjectAt, fn: Fn }
  | { kind: 'accessor', property: string, field: string }
  | { kind: 'add', property: string | symbol, descriptor: PropertyDescriptor }
)

const DEFAULT_PRIORITY = 1000

/** Chave dos metadados (`Symbol.metadata`) gravados pelos decorators. */
const OPS = Symbol('asterflow.mixin.ops')
/** Mixin compilado anexado à classe decorada com `@Mixin.target()`. */
const COMPILED = Symbol('asterflow.mixin')

// Runtimes sem `Symbol.metadata` nativo (o esbuild usa o mesmo fallback).
;(Symbol as { metadata?: symbol }).metadata ??= Symbol.for('Symbol.metadata')

type Metadata = Record<PropertyKey, unknown>

function opsOf(metadata: Metadata): MixinOperation[] {
  if (!Object.hasOwn(metadata, OPS)) metadata[OPS] = []
  return metadata[OPS] as MixinOperation[]
}

/**
 * Reescrita de uma classe do framework, aplicada **por app** (ver `ClassRegistry`).
 *
 * API programática:
 * ```ts
 * Mixin.into(AsterResponse)
 *   .inject('json', 'before', (info) => { info.args[0] = normalize(info.args[0]) })
 *   .around('send', function (proceed, ...args) { return proceed(...args) })
 *   .overwrite('status', function (code) { ... })
 *   .add({ pretty() { ... } })
 * ```
 *
 * Decorators (stage 3):
 * ```ts
 * @Mixin.target(AsterResponse)
 * class PrettyJson extends Mixin.of(AsterResponse) {
 *   @Mixin.inject('json', 'before') beforeJson(info: CallbackInfo) {}
 *   @Mixin.around('send') wrap(proceed: Function, ...args: unknown[]) { return proceed(...args) }
 *   @Mixin.overwrite() status(code: number) { return this }
 *   @Mixin.accessor('context') accessor ctx: unknown
 *   pretty() {} // sem decorator => método novo
 * }
 * ```
 */
export class Mixin<T extends object = object> {
  readonly operations: MixinOperation[] = []
  readonly priority: number
  readonly name: string
  /** Ver `MixinOptions.once`. */
  readonly once: boolean

  constructor(readonly target: AnyClass<T>, options: MixinOptions = {}) {
    this.priority = options.priority ?? DEFAULT_PRIORITY
    this.name = options.name ?? `${target.name}Mixin`
    this.once = options.once ?? false
  }

  static into<T extends object>(target: AnyClass<T>, options?: MixinOptions): Mixin<T> {
    return new Mixin(target, options)
  }

  /** Substitui o método inteiro (para chamar o original, use `around`). */
  overwrite<M extends MethodName<T>>(method: M, fn: (this: T, ...args: ArgsOf<T, M>) => ReturnOf<T, M>): this {
    this.operations.push({ kind: 'overwrite', method, fn: fn as Fn })
    return this
  }

  /** Envolve o método: `proceed(...args)` chama a próxima camada (ou o original). */
  around<M extends MethodName<T>>(
    method: M,
    fn: (this: T, proceed: (...args: ArgsOf<T, M>) => ReturnOf<T, M>, ...args: ArgsOf<T, M>) => ReturnOf<T, M>
  ): this {
    this.operations.push({ kind: 'around', method, fn: fn as Fn })
    return this
  }

  /** Executa antes (pode alterar args/cancelar) ou depois (pode trocar o retorno) do método. */
  inject<M extends MethodName<T>>(
    method: M,
    at: InjectAt,
    fn: (this: T, info: CallbackInfo<ArgsOf<T, M>, Awaited<ReturnOf<T, M>>>) => void | Promise<void>
  ): this {
    this.operations.push({ kind: 'inject', method, at, fn: fn as Fn })
    return this
  }

  /** Expõe `field` (inclusive `private`/`protected` do TS) como `property` no alvo. Não alcança `#campos`. */
  accessor(property: string, field: string = property): this {
    this.operations.push({ kind: 'accessor', property, field })
    return this
  }

  /** Adiciona métodos/campos novos. Nome já existente no alvo => erro (use `overwrite`). */
  add(members: Record<string | symbol, unknown>): this {
    for (const property of Reflect.ownKeys(members)) {
      const descriptor = Object.getOwnPropertyDescriptor(members, property)
      if (descriptor) this.operations.push({ kind: 'add', property, descriptor })
    }
    return this
  }

  /** `true` se `value` é um `Mixin` ou uma classe decorada com `@Mixin.target()`. */
  static is(value: unknown): value is Mixin | AnyClass {
    return value instanceof Mixin || (typeof value === 'function' && COMPILED in value)
  }

  /** Normaliza `Mixin` ou classe decorada. */
  static from(value: Mixin | AnyClass): Mixin {
    if (value instanceof Mixin) return value
    const compiled = (value as unknown as Record<symbol, unknown>)[COMPILED]
    if (compiled instanceof Mixin) return compiled
    throw new TypeError(`"${value.name}" is not a mixin: decorate it with @Mixin.target(<Class>)`)
  }

  /**
   * Símbolo da classe compilada que aponta para o `ClassRegistry` (o app)
   * que a compilou. `Mixin.context()` o usa; `Symbol.for` sobrevive a
   * cópias duplicadas do pacote.
   */
  static readonly REGISTRY: unique symbol = Symbol.for('asterflow.mixin.registry') as never

  /**
   * Contexto resolvido (config + decorate + derive) do plugin `plugin` no app
   * dono de `self` (uma instância criada por `app.classes.get(...)` ou
   * atualizada por `upgrade()`). Use dentro de um método de mixin:
   * `Mixin.context(this, cookiePlugin)`. `undefined` quando `self` não vem de
   * uma classe compilada, o plugin não está registrado nesse app ou o app
   * não ligou o registro (`ClassRegistry.bindContext`). Antes do `listen()`
   * só a config existe (sem `derive`).
   */
  static context<P extends { name: string }>(self: object, plugin: P | string): InferPluginContext<P> | undefined {
    const registry = (self.constructor as unknown as Record<symbol, { context?: (name: string) => object | undefined } | undefined> | undefined)?.[Mixin.REGISTRY]
    return registry?.context?.(typeof plugin === 'string' ? plugin : plugin.name) as InferPluginContext<P> | undefined
  }

  /** Base tipada para classes de mixin: `this` dentro dos métodos é a instância do alvo. */
  static of<C extends AnyClass>(target: C): new () => InstanceType<C> {
    // Classe vazia nomeada como o alvo (stack traces legíveis); só os tipos vêm do alvo.
    const name = `${target.name}Mixin`
    // Construtor explícito: o JSC não marca como chamado o construtor implícito (cobertura de funções).
    return { [name]: class { constructor() {} } }[name] as new () => InstanceType<C>
  }

  // ----- decorators stage 3 -----

  /** Decorator de classe: transforma a classe num `Mixin` do alvo. */
  static target<T extends object>(target: AnyClass<T>, options: MixinOptions = {}) {
    return (cls: AnyClass, context: ClassDecoratorContext): void => {
      const mixin = new Mixin(target, { name: String(context.name ?? cls.name), ...options })
      const ops = opsOf(context.metadata as Metadata)
      mixin.operations.push(...ops)

      // Membros sem decorator viram `add` (como métodos novos de um mixin Java).
      const claimed = new Set(ops.map((op) => op.member))
      for (const property of Reflect.ownKeys(cls.prototype)) {
        if (property === 'constructor' || claimed.has(property)) continue
        const descriptor = Object.getOwnPropertyDescriptor(cls.prototype, property)
        if (descriptor) mixin.operations.push({ kind: 'add', property, descriptor })
      }
      Object.defineProperty(cls, COMPILED, { value: mixin })
    }
  }

  /** `@Mixin.overwrite()` substitui o método de mesmo nome; `@Mixin.overwrite('outro')` escolhe o alvo. */
  static overwrite(method?: string) {
    return (fn: DecoratedMethod, context: ClassMethodDecoratorContext): void => {
      opsOf(context.metadata as Metadata).push({ kind: 'overwrite', method: method ?? String(context.name), fn: fn as Fn, member: context.name })
    }
  }

  static around(method: string) {
    return (fn: DecoratedMethod, context: ClassMethodDecoratorContext): void => {
      opsOf(context.metadata as Metadata).push({ kind: 'around', method, fn: fn as Fn, member: context.name })
    }
  }

  static inject(method: string, at: InjectAt) {
    return (fn: DecoratedMethod, context: ClassMethodDecoratorContext): void => {
      opsOf(context.metadata as Metadata).push({ kind: 'inject', method, at, fn: fn as Fn, member: context.name })
    }
  }

  /** Em `accessor` ou getter: espelha `field` do alvo. */
  static accessor(field?: string) {
    return (_value: unknown, context: ClassAccessorDecoratorContext | ClassGetterDecoratorContext): void => {
      const property = String(context.name)
      opsOf(context.metadata as Metadata).push({ kind: 'accessor', property, field: field ?? property, member: context.name })
    }
  }
}
