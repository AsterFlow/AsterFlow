import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { MergeProps, Method, MethodProps, Prettify } from '@asterflow/router'
import type { AnyAsterflow, ExtendedAsterflow, RouteEntry, RouteMatch } from 'asterflow'
import type { Plugin } from '../controllers/Plugin'
import type { PluginState } from '../controllers/PluginState'
import type { AnyClass, Mixin } from '../mixin/Mixin'

/** Definição única que tipa um plugin; cada elo do builder troca só o campo que muda. */
export interface PluginProps {
  path: string
  instance: AnyAsterflow
  config: Record<string, unknown>
  decorate: Record<string, unknown>
  derive: Record<string, unknown>
  extension: Record<string, unknown>
}

/** `Runtime` de `@asterflow/adapter` (só tipo). */
export type { Runtime } from '@asterflow/adapter'
/** `AsterRequest<Runtime>` (qualquer runtime), o tipo de `HookArgs.request`. */
export type { AnyAsterRequest } from '@asterflow/request'

export interface DefaultPluginProps extends PluginProps {
  config: {}
  decorate: {}
  derive: {}
  extension: {}
}

/** `MergeProps` achatado: o hover do plugin mostra o objeto final. */
export type PatchProps<Props, Patch> = Prettify<MergeProps<Props, Patch>>

export type AnyPlugin = Plugin<PluginProps>
export type AnyPluginHooks = PluginHooks<AnyAsterflow, Record<string, unknown>, object>
export type AnyPlugins = Record<string, ResolvedPlugin<AnyPlugin>>
export type AnyPluginInstance = ResolvedPlugin<AnyPlugin> & { hooks: AnyPluginHooks, logger: PluginLogger }

/** Logger do plugin: filho do logger do core com o nome do plugin (`asterflow:<name>`). */
export type PluginLogger = AnyAsterflow['logger']

/** Contexto materializado do plugin: config + decorate + derive. */
export type PluginContext<Props extends PluginProps> = Prettify<Props['config'] & Props['decorate'] & Props['derive']>

export type InferPluginExtension<P> = P extends Plugin<infer Props> ? Props['extension'] : {}
export type InferPluginContext<P> = P extends Plugin<infer Props> ? PluginContext<Props> : {}

/** Chaves de config sem default, declaradas por `.requires<{...}>()`. */
export type InferRequiredConfig<P> = P extends Plugin<infer Props>
  ? Props extends { required: infer R extends object } ? R : {}
  : {}

/**
 * Tipo do contexto de cada plugin pelo nome, para `app.plugin('nome')` sem
 * importar o plugin. Plugins declaram por augmentation:
 * `declare module '@asterflow/plugin' { interface PluginRegistry { cookie: CookieConfig } }`.
 */
export interface PluginRegistry {}

/** Chaves de `.requires<R>()` a partir das `Props` (`{}` sem `requires`). */
export type InferRequiredProps<Props> = Props extends { required: infer R extends object } ? R : {}

/** Dependência declarada por `Plugin.optionalDependency()`. */
export interface OptionalDependency {
  /** Nome do plugin do qual este depende opcionalmente. */
  plugin: string
  /** Chaves de config obrigatórias quando `plugin` não está registrado. */
  requiresWhenAbsent: readonly string[]
}

/**
 * Config aceita por `app.use(plugin, config)`: campos com default em
 * `.config()` são opcionais; os de `.requires()` são obrigatórios.
 */
export type InferConfigArgument<P> = P extends Plugin<infer Props> ? Prettify<Partial<Props['config']> & InferRequiredConfig<P>> : never

/** Argumentos de config do `app.use()`: obrigatório só quando o plugin tem `.requires()`. */
export type UseConfigArgs<P> = {} extends InferRequiredConfig<P>
  ? [config?: InferConfigArgument<P>]
  : [config: InferConfigArgument<P>]

/**
 * Posição de um hook (`plugin.on(event, fn, options)`). Ordem final: `order`
 * (`'first'`, padrão, `'last'`), depois `priority` (maior primeiro, padrão 0),
 * depois a ordem de registro. Sem opções, a ordem é a de registro.
 * `final` (só `onSend`): roda depois de todos os outros `onSend`, sobre a
 * resposta que realmente sai (inclusive o 500 que substitui um hook que lançou).
 */
export interface HookOptions {
  order?: 'first' | 'last'
  priority?: number
  final?: boolean
}

/** Plugin construído por `build()`, como fica guardado na instância do AsterFlow. */
export type ResolvedPlugin<P> = P extends Plugin<infer Props>
  ? {
    name: Props['path']
    context: PluginContext<Props>
    hooks: PluginHooks<AnyAsterflow, PluginContext<Props>, Props['extension']>
    _extensionFn?: ExtensionFn<Props>
    resolvers: Resolver[]
    mixins: readonly (Mixin | AnyClass)[]
    /** `false`: fora do objeto `plugins` achatado (ver `Plugin.flatten()`). Ausente = `true`. */
    flatten?: boolean
    dependencies?: readonly OptionalDependency[]
  }
  : never

/**
 * Callback bivariante (truque padrão do TS para handlers de evento): sem ele,
 * `PluginHooks<_, { roles: Role[] }, _>` não seria atribuível ao contrato base
 * e o `.use(plugin)` do core perderia a inferência do contexto de cada plugin.
 */
export type BivariantCallback<Args extends unknown[], Result> = {
  bivarianceHack(...args: Args): Result
}['bivarianceHack']

export type ExtensionFn<Props extends PluginProps> =
  BivariantCallback<[app: Props['instance'], context: PluginContext<Props>, logger: PluginLogger], Props['extension']>

type LifecycleHook<Args extends unknown[]> = BivariantCallback<Args, unknown>

/**
 * Hook de ciclo de vida com `state` obrigatório (assinatura principal, a que
 * `Parameters<>` enxerga) e uma sobrecarga de compat sem o 4º argumento, para
 * quem chama o hook direto com `(app, context, logger)`.
 */
export type StateLifecycleHook<Args extends [unknown, unknown, unknown, unknown]> =
  LifecycleHook<[Args[0], Args[1], Args[2], state?: Args[3]]> & LifecycleHook<Args>

export type PluginHooks<
  Instance extends AnyAsterflow,
  Context extends Record<string, unknown>,
  Extension extends object = {},
  State extends object = Record<string, unknown>
> = {
  /**
   * Hooks de ciclo de vida: `state` (4º argumento) é o `PluginState` deste
   * plugin neste app, o mesmo de `HookArgs.state`. O core sempre o passa, e o
   * tipo declara `state` obrigatório (`StateLifecycleHook`). A sobrecarga com 3
   * argumentos fica só para compat de quem chama o hook direto (testes).
   */
  beforeInitialize?: StateLifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
  afterInitialize?: StateLifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
  /** Início do `app.close()`, antes de o servidor parar (feche WebSockets/SSE aqui). */
  beforeClose?: StateLifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
  /** Fim do `app.close()`, depois de o servidor parar (libere conexões, timers...). */
  onClose?: StateLifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
  onRequest?: LifecycleHook<[HookArgs<Instance, Context, State>]>[]
  onResponse?: LifecycleHook<[HookArgs<Instance, Context, State>]>[]
  /**
   * Toda resposta, logo antes de ser enviada: rotas, 404, curto-circuito do
   * `onRequest`, 422, exceções e erros do adapter. Devolver uma `AsterResponse`
   * a substitui para os hooks seguintes e para o envio. `router` é `undefined`
   * quando nenhuma rota casou.
   */
  onSend?: LifecycleHook<[HookArgs<Instance, Context, State>]>[]
  /**
   * Depois do envio, com a resposta que realmente saiu (rota, substituta de um
   * `onSend`, 500 do core ou o 500 de fallback do adapter). Roda uma vez por
   * pedido. Os cabeçalhos já foram escritos: só observe (log, métricas,
   * limpeza). `error`: falha do envio, se houve. Erros do hook são logados.
   */
  onFinal?: LifecycleHook<[OnFinalArgs<Instance, Context, State>]>[]
}

type LifecycleArgs<Instance extends AnyAsterflow, Context, Extension extends object, State extends object> =
  [app: ExtendedAsterflow<Instance> & Extension, context: Context, logger: PluginLogger, state: PluginState<State>]

/**
 * Hooks como `plugin.on(event, handler)` os declara: iguais a `PluginHooks`,
 * mas com `state` obrigatório nos de ciclo de vida (o core sempre o passa),
 * como `HookArgs.state` nos hooks por pedido.
 */
export type DefinedPluginHooks<
  Instance extends AnyAsterflow,
  Context extends Record<string, unknown>,
  Extension extends object = {},
  State extends object = Record<string, unknown>
> = Omit<PluginHooks<Instance, Context, Extension, State>, 'beforeInitialize' | 'afterInitialize' | 'beforeClose' | 'onClose'> & {
  beforeInitialize?: LifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
  afterInitialize?: LifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
  beforeClose?: LifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
  onClose?: LifecycleHook<LifecycleArgs<Instance, Context, Extension, State>>[]
}

/** Schema do `PluginState` declarado por `.state<S>()` (`Record<string, unknown>` sem declaração). */
export type InferStateProps<Props> = Props extends { state: infer S extends object } ? S : Record<string, unknown>

/** Rota casada vista pelos hooks; `router.route.extensions` tem as `RouteExtensions` (augmentation). */
export type HookRoute = RouteEntry<string, Method<MethodProps>>

/** `RouteMatch` do core visto pelos hooks. */
export type HookRouteMatch = RouteMatch<HookRoute>

export type HookArgs<Instance extends AnyAsterflow, Context = Record<string, unknown>, State extends object = Record<string, unknown>> = {
  instance: ExtendedAsterflow<Instance>
  /** `undefined` quando nenhuma rota casou: os hooks também cobrem respostas 404. */
  router?: HookRoute
  /**
   * O `RouteMatch` do pedido (`entry`, `route`, `params`, `url`), o mesmo objeto
   * que o core usa para `request.url`: ler `match.params` não reparseia. Só nos
   * hooks `onRequest`/`onResponse`; `undefined` quando nenhuma rota casou.
   */
  match?: HookRouteMatch
  /** O mesmo tipo público `AsterRequest` (qualquer runtime): sem casts nos plugins. */
  request: AnyAsterRequest
  response: AsterResponse
  plugin: AnyPluginInstance
  /** Contexto deste plugin (config + decorate + derive), já tipado. */
  context: Context
  /** Logger deste plugin (`asterflow:<name>`), derivado do logger do core. */
  logger: PluginLogger
  /** Estado deste plugin neste app, o mesmo do 4º argumento dos hooks de ciclo de vida. */
  state: PluginState<State>
}

/** Resolve parte do contexto do plugin no `listen()`; o retorno é fundido no contexto. */
export type Resolver = BivariantCallback<[context: Record<string, unknown>], Promise<Record<string, unknown>>>

export type OnRequestArgs<Instance extends AnyAsterflow = AnyAsterflow, Context = Record<string, unknown>> = HookArgs<Instance, Context>
export type OnSendArgs<Instance extends AnyAsterflow = AnyAsterflow, Context = Record<string, unknown>> = HookArgs<Instance, Context>
export type OnFinalArgs<Instance extends AnyAsterflow = AnyAsterflow, Context = Record<string, unknown>, State extends object = Record<string, unknown>> = HookArgs<Instance, Context, State> & {
  /** Falha do envio (stream abortado, `send` que lançou), se houve. */
  error?: unknown
}
