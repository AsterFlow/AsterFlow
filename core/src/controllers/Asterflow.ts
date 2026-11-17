import { adapters, UpgradeRegistry, type Adapter, type AnyAdapter, type CloseOptions, type Runtime } from '@asterflow/adapter'
import type {
  AnyPlugin,
  AnyPluginHooks,
  AnyPluginInstance,
  InferPluginContext,
  InferPluginExtension,
  PluginProps,
  PluginRegistry,
  UseConfigArgs
} from '@asterflow/plugin'
import { ClassRegistry, Plugin, PluginConfigError, PluginState } from '@asterflow/plugin'
import type { BodyTooLargeError, Request } from '@asterflow/request'
import { AsterResponse, HttpErrorBody, isAsterResponse, ResponseStream } from '@asterflow/response'
import { joinRoutePath, METHODS, Router, type AnyRouter, type MergeProps, type Method, type MethodKeys, type MethodProps } from '@asterflow/router'
import { Analyze, ErrorLog } from '@asterflow/url-parser'
import { Reminist } from 'reminist'
import { Logger } from './Logger'
import { RouteMatch } from './RouteMatch'
import { ValidationIssues } from './ValidationIssues'
import type { AsterFlowOptions } from '../types/asterflow'
import type { AnyReminist, DefaultReminist, InferReministContext } from '../types/reminist'
import type { BuildRouteContext, BuildRoutesContext, RouteEntry } from '../types/routes'

/** Definição única que tipa a aplicação; cada `.controller()`/`.use()` troca só o campo que muda. */
export interface AsterFlowDef {
  drive: AnyAdapter
  routes: AnyReminist
  extension: object
}

export interface DefaultAsterFlowDef extends AsterFlowDef {
  drive: Adapter<Runtime.Node>
  routes: DefaultReminist
  extension: {}
}

/** Eventos de hook por pedido/ciclo de vida que o core ordena (`order`/`priority`). */
type HookEvent = keyof AnyPluginHooks

/** Hook pronto para rodar: o plugin dono, o handler e se é `final` (só `onSend`). */
interface OrderedHook {
  plugin: AnyPluginInstance
  hook: (...args: never[]) => unknown
  final: boolean
}

const ORDER_RANK = { first: 0, last: 2 } as const

type WithRoutes<Def extends AsterFlowDef, Routes> =
  AsterFlow<MergeProps<Def, { routes: Reminist<InferReministContext<Def['routes']> & Routes, MethodKeys[]> }>>

export class AsterFlowInstance<const Def extends AsterFlowDef = DefaultAsterFlowDef> {
  readonly driver!: Def['drive']
  readonly reminist!: Def['routes']
  /** Logger raiz da aplicação (`options.logger` ou `new Logger()`). */
  readonly logger: Logger
  /** Mixins deste app: classes efetivas de `AsterResponse`, `Request`, `Adapter`... (ver `@asterflow/plugin`). */
  readonly classes = new ClassRegistry()
  readonly #plugins: AnyPluginInstance[] = []
  readonly #routes: RouteEntry<string, Method<MethodProps>>[] = []
  #context: Record<string, unknown> = {}
  /** Estado de cada plugin registrado neste app (`HookArgs.state`). */
  readonly #states = new WeakMap<AnyPluginInstance, PluginState>()
  /** Contexto de cada plugin pelo nome (sem colisão de chaves entre plugins). */
  readonly #contexts = new Map<string, Record<string, unknown>>()
  /** Hooks ordenados por evento; limpo a cada `use()` e `listen()`. */
  readonly #hookCache = new Map<HookEvent, OrderedHook[]>()
  /** Rota casada por pedido, para o `router` dos hooks `onSend`. */
  readonly #matched = new WeakMap<Request<Runtime>, RouteEntry<string, Method<MethodProps>>>()
  /** `close()` em andamento (limpo quando termina, para um novo ciclo listen/close). */
  #closing: Promise<void> | undefined = undefined
  /** `listen()` em andamento: o `close()` espera por ele antes de parar o servidor. */
  #listening: Promise<void> | undefined = undefined

  constructor(options?: AsterFlowOptions<Def['drive']>) {
    this.logger = options?.logger ?? new Logger()
    // `Mixin.context(this, plugin)` nas classes compiladas deste app.
    this.classes.bindContext((name) => this.#contexts.get(name))
    // Driver próprio do app (herda do singleton `adapters.*` sem alterá-lo).
    const driver: AnyAdapter = Object.create(options?.driver ?? adapters.node)
    driver.logger = this.logger.child('adapter')
    driver.classes = this.classes
    // Lookup dinâmico (não `.bind`): mixins em `handleRequest` valem após o `listen()`.
    driver.onRequest = (request: Request<Runtime>, response: AsterResponse) => this.handleRequest(request, response)
    driver.onSend = (request: Request<Runtime>, response: AsterResponse) => this.handleSend(request, response)
    driver.onFinal = (request: Request<Runtime>, response: AsterResponse, error?: unknown) => this.handleFinal(request, response, error)
    driver.maxBodyBytes = options?.maxBodyBytes
    driver.drainCap = options?.body?.drainCap
    driver.drainTimeoutMs = options?.body?.drainTimeoutMs
    driver.maxBufferBytes = options?.body?.maxBufferBytes
    driver.trustProxy = options?.trustProxy
    // Estado de servidor próprio do app: fechar um app não para outro que use o mesmo singleton.
    // `new` direto (não `classes.get`): o registro ainda aceita mixins; o `#applyMixins` faz o upgrade.
    Object.assign(driver, { upgrades: new UpgradeRegistry(), handle: undefined })
    Object.assign(this, { driver, reminist: new Reminist({ keys: [...METHODS] }) })
  }

  /**
   * Rotas registradas (um item por `Method`, com path final e métodos HTTP),
   * na ordem de registro. Usado por plugins de introspecção (ex.: `@asterflow/openapi`).
   */
  routes(): readonly RouteEntry<string, Method<MethodProps>>[] {
    return this.#routes
  }

  /**
   * Contexto de um plugin registrado, sem colisão com os outros (o objeto
   * `plugins` dos handlers é achatado: chaves iguais, o último vence). Com o
   * próprio `Plugin` o retorno é tipado; com o nome, genérico. `undefined`
   * para plugin não registrado. Valores de `derive`/`decorate` existem depois do `listen()`.
   *
   * Pelo nome, sem importar o plugin (evita import circular): declare o tipo em
   * `PluginRegistry` (`declare module '@asterflow/plugin' { interface PluginRegistry { cookie: CookieConfig } }`).
   * Com o plugin construído dos hooks (`args.plugin`), devolve o tipo do `context` dele.
   * Dentro de hooks de pedido use `args.instance.plugin(outroPlugin)` (o
   * `instance` é o app); nos hooks de ciclo de vida, `app.plugin(...)`.
   * Ordem dos overloads: `Plugin`, instância `{ name, context }`, nome do
   * `PluginRegistry`, nome qualquer (o genérico por último).
   */
  plugin<P extends AnyPlugin>(plugin: P): InferPluginContext<P> | undefined
  plugin<I extends { name: string, context: object }>(instance: I): I['context'] | undefined
  plugin<N extends keyof PluginRegistry & string>(name: N): PluginRegistry[N] | undefined
  plugin(name: string): Record<string, unknown> | undefined
  plugin(target: { name: string } | string): unknown {
    return this.#contexts.get(typeof target === 'string' ? target : target.name)
  }

  /**
   * Rota para `method` + `pathname`, como o roteamento do core a escolhe:
   * o método exato; `HEAD` sem rota própria cai na rota `GET` (RFC 9110
   * §9.3.2: o corpo não é enviado); por fim uma rota `'all'`. Um método
   * específico vence `'all'` no mesmo path.
   */
  findRoute(method: string, pathname: string): RouteEntry<string, Method<MethodProps>> | undefined {
    return this.matchRoute(method, pathname)?.entry
  }

  /**
   * Como `findRoute()`, mas com os parâmetros do path: devolve um
   * `RouteMatch` (`entry`, `route`, `params`, `url`), com o mesmo parser que o
   * `handleRequest` aplica (é o mesmo objeto que ele usa). Uma query string no
   * `pathname` é aceita: ela é ignorada no casamento, `match.pathname` vem sem
   * ela e `match.target` guarda o valor cru.
   * `undefined` quando nenhuma rota casa. Funciona antes do `listen()`.
   */
  matchRoute(method: string, pathname: string): RouteMatch | undefined {
    const lower = method.toLowerCase()
    const path = RouteMatch.stripQuery(pathname)
    const find = (key: string): RouteEntry<string, Method<MethodProps>> | undefined => this.reminist.find(key, path)?.node?.store
    const entry = find(lower) ?? (lower === 'head' ? find('get') : undefined) ?? (lower === 'all' ? undefined : find('all'))
    return entry ? new RouteMatch(entry, pathname) : undefined
  }

  /** Registra um `Method` ou expande um `Router` na raiz. */
  controller<const Route extends AnyRouter>(route: Route): WithRoutes<Def, BuildRouteContext<Route>>
  controller(route: AnyRouter): unknown {
    this.addEntry(route, '/')
    return this
  }

  /** Registra vários controllers sob um `basePath` comum. */
  middleware<const BasePath extends string, const Routes extends readonly AnyRouter[]>(
    options: { basePath: BasePath, controllers: Routes }
  ): WithRoutes<Def, BuildRoutesContext<BasePath, Routes>>
  middleware({ basePath, controllers }: { basePath: string, controllers: readonly AnyRouter[] }): unknown {
    for (const route of controllers) this.addEntry(route, basePath)
    return this
  }

  use<Plug extends Plugin<PluginProps>>(plugin: Plug, ...config: UseConfigArgs<Plug>): AsterFlow<MergeProps<Def, { extension: Def['extension'] & InferPluginExtension<Plug> }>>
  use(plugin: AnyPlugin, config?: Record<string, unknown>): unknown {
    const built = { ...plugin.build(config), logger: this.logger.child(plugin.name) }
    for (const mixin of built.mixins) this.classes.register(mixin, plugin.name)
    this.#plugins.push(built)
    this.#contexts.set(built.name, built.context)
    this.#hookCache.clear()
    if (built._extensionFn) Object.assign(this, built._extensionFn(this, built.context, built.logger))
    return this
  }

  /** Compila os mixins (uma vez) e os aplica às instâncias que já existem: app, driver e loggers. */
  #applyMixins(): void {
    if (this.classes.locked) return
    this.classes.lock()
    if (this.classes.size === 0) return
    this.classes.upgrade(this)
    this.classes.upgrade(this.driver)
    this.classes.upgrade(this.driver.upgrades)
    for (const logger of new Set([this.logger, this.driver.logger, ...this.#plugins.map((plugin) => plugin.logger)])) {
      if (logger) this.classes.upgrade(logger)
    }
  }

  /**
   * Resolve os contextos dos plugins e sobe o servidor entre `beforeInitialize`
   * e `afterInitialize`. Lança se o app já está escutando (ou subindo): chame
   * `close()` antes de um novo `listen()`.
   */
  async listen(...args: Parameters<Def['drive']['listen']>) {
    if (this.#listening || this.driver.handle) throw new Error('The app is already listening; call close() before calling listen() again')
    const listening = this.start(args)
    this.#listening = listening
    try {
      await listening
    } finally {
      if (this.#listening === listening) this.#listening = undefined
    }
  }

  /**
   * Para o servidor: `beforeClose` dos plugins, `driver.close()` e `onClose`.
   * Os hooks rodam mesmo sem `listen()`. Um `listen()` ainda em andamento é
   * esperado antes (o servidor que ele sobe também é fechado). Chamadas
   * concorrentes recebem a mesma `Promise`; depois que ela termina, um novo
   * `close()` roda de novo (ciclos listen/close repetidos funcionam, e um
   * `close()` que falhou pode ser repetido). Se um `beforeClose` lançar, o
   * servidor ainda para e a `Promise` rejeita com o erro.
   */
  close(options?: CloseOptions): Promise<void> {
    this.#closing ??= (async () => {
      try {
        // Um `listen()` que falhar já foi reportado a quem o chamou.
        await Promise.allSettled([this.#listening])
        try {
          await this.runLifecycle('beforeClose')
        } finally {
          await this.driver.close(options)
        }
        await this.runLifecycle('onClose')
      } finally {
        this.#closing = undefined
      }
    })()
    return this.#closing
  }

  /** Corpo do `listen()`: mixins, contextos dos plugins e o `listen` do driver. */
  protected async start(args: Parameters<Def['drive']['listen']>): Promise<void> {
    this.#applyMixins()
    this.#hookCache.clear()

    PluginConfigError.check(this.#plugins)
    // Dono de cada chave do objeto `plugins` achatado, para avisar colisões.
    const owners = new Map<string, string>()
    for (const plugin of this.#plugins) {
      for (const resolve of plugin.resolvers) Object.assign(plugin.context, await resolve(plugin.context))
      // `flatten: false`: só em `app.plugin(plugin)`.
      if (plugin.flatten === false) continue
      for (const key of Object.keys(plugin.context)) {
        const owner = owners.get(key)
        if (owner !== undefined && owner !== plugin.name) {
          this.logger.warn('Plugin context key collision in the flattened `plugins` object', {
            Key: key,
            Plugins: `${owner}, ${plugin.name}`,
            Solution: `"${plugin.name}" wins; read each context with app.plugin(plugin), or create one of them with Plugin.create({ name, flatten: false })`
          })
        }
        owners.set(key, plugin.name)
      }
      Object.assign(this.#context, plugin.context)
    }

    await this.runLifecycle('beforeInitialize')
    await Reflect.apply(this.driver.listen, this.driver, args)
    await this.runLifecycle('afterInitialize')
  }

  protected async handleRequest(request: Request<Runtime>, response: AsterResponse = new (this.classes.get(AsterResponse))()) {
    const match = this.matchRoute(request.getMethod(), request.getPathname())
    const entry = match?.entry
    if (entry) this.#matched.set(request, entry)

    const args = { instance: this, router: entry, match, request, response }
    for (const { plugin, hook } of this.collectHooks('onRequest')) {
      const result = await hook({ ...args, plugin, context: plugin.context, logger: plugin.logger, state: this.stateOf(plugin) } as never)
      if (isAsterResponse(result)) return result
    }

    if (!match) return response.notFound(HttpErrorBody.create(404, 'ROUTE_NOT_FOUND', `Unable to find route: ${request.getPathname()}`))
    // Só erros do parse de params viram 400 `AST_ERROR`; erros do handler seguem 500.
    if (match.isDynamic) {
      try {
        // Uma única fonte: `request.url`/params vêm do mesmo `RouteMatch` de `matchRoute()`.
        // `parse()` força o parse AGORA, para que um erro do url-parser vire 400
        // neste try (e não 500 dentro do handler). Não remover.
        match.parse()
        request.url = match.url
      } catch (err) {
        this.logger.error('Invalid route params', err, { Method: request.getMethod(), Path: request.getPathname() })
        // `match.params` já converte o erro do url-parser em `ErrorLog`.
        return this.#errorResponse(response, err)
      }
    }
    try {
      const returned = await this.runHandler(match.route, request, response)
      // O core sempre envia `response`; outra instância devolvida pelo handler/middleware
      // nunca é enviada: um corpo stream (FileBody, Readable, ReadableStream) dela é liberado.
      if (isAsterResponse(returned) && returned !== response) this.#discardBody(returned.body)
      for (const { plugin, hook } of this.collectHooks('onResponse')) {
        await hook({ ...args, plugin, context: plugin.context, logger: plugin.logger, state: this.stateOf(plugin) } as never)
      }
      return response
    } catch (err) {
      this.logger.error('Request handler failed', err, { Method: request.getMethod(), Path: request.getPathname() })
      // Um `ErrorLog` lançado de propósito segue 400; o `Error` comum (mesmo no formato
      // `Error [E_...]` do url-parser) não é mais convertido aqui: segue 500.
      // O corpo preparado antes da falha nunca será enviado: um stream é liberado.
      const pending = response.body
      this.#errorResponse(response, err)
      this.#discardBody(pending)
      return response
    }
  }

  /** Libera um corpo stream que não será enviado (idempotente para `FileBody`). */
  #discardBody(body: unknown): void {
    if (ResponseStream.isStream(body)) void ResponseStream.discard(body)
  }

  #errorResponse(response: AsterResponse, err: unknown) {
    return err instanceof ErrorLog
      ? response.badRequest(HttpErrorBody.create(400, 'AST_ERROR', err.message, { code: err.code, start: err.start, end: err.end }))
      : response.internalServerError(HttpErrorBody.internal(err))
  }

  /**
   * Hooks de `event` de todos os plugins, ordenados por `order` (`'first'`,
   * padrão, `'last'`), `priority` (maior primeiro) e ordem de registro
   * (plugin, depois hook). Sem opções, é a ordem de registro. Em cache por
   * evento, limpo em `use()` e `listen()`.
   */
  protected collectHooks(event: HookEvent): readonly OrderedHook[] {
    const cached = this.#hookCache.get(event)
    if (cached) return cached
    const entries: Array<OrderedHook & { rank: number, priority: number, seq: number }> = []
    for (const plugin of this.#plugins) {
      for (const hook of plugin.hooks[event] ?? []) {
        const options = Plugin.hookOptions(hook)
        entries.push({
          plugin,
          hook: hook as OrderedHook['hook'],
          final: event === 'onSend' && options.final === true,
          rank: options.order ? ORDER_RANK[options.order] : 1,
          priority: options.priority ?? 0,
          seq: entries.length
        })
      }
    }
    entries.sort((a, b) => a.rank - b.rank || b.priority - a.priority || a.seq - b.seq)
    const ordered = entries.map(({ plugin, hook, final }) => ({ plugin, hook, final }))
    this.#hookCache.set(event, ordered)
    return ordered
  }

  /**
   * Hooks `onSend` para toda resposta que sai pelo adapter, na ordem de
   * `collectHooks`. Um hook que devolve `AsterResponse` a substitui. Um hook
   * que lança é logado e a resposta vira o 500 padronizado, que segue pelos
   * hooks restantes (helmet/CORS/compressão ainda o tratam). Os hooks
   * `{ final: true }` rodam por último, sobre a resposta que de fato sai; um
   * deles que lance troca a resposta pelo 500 sem repetir os `final` anteriores.
   */
  protected async handleSend(request: Request<Runtime>, response: AsterResponse): Promise<AsterResponse> {
    const router = this.#matched.get(request)
    const hooks = this.collectHooks('onSend')
    let current = response
    for (const { plugin, hook } of [...hooks.filter((item) => !item.final), ...hooks.filter((item) => item.final)]) {
      try {
        const result = await hook({ instance: this, router, request, response: current, plugin, context: plugin.context, logger: plugin.logger, state: this.stateOf(plugin) } as never)
        if (isAsterResponse(result)) current = result
      } catch (err) {
        plugin.logger.error('onSend hook failed', err, { Method: request.getMethod(), Path: request.getPathname() })
        current = new (this.classes.get(AsterResponse))().internalServerError(HttpErrorBody.internal(err))
      }
    }
    return current
  }

  /**
   * Hooks `onFinal`, depois do envio, com a resposta que realmente saiu.
   * Um hook que lança é logado e os seguintes ainda rodam.
   */
  protected async handleFinal(request: Request<Runtime>, response: AsterResponse, error?: unknown): Promise<void> {
    const router = this.#matched.get(request)
    for (const { plugin, hook } of this.collectHooks('onFinal')) {
      try {
        await hook({ instance: this, router, request, response, error, plugin, context: plugin.context, logger: plugin.logger, state: this.stateOf(plugin) } as never)
      } catch (err) {
        plugin.logger.error('onFinal hook failed', err, { Method: request.getMethod(), Path: request.getPathname() })
      }
    }
  }

  protected async runLifecycle(hookName: 'beforeInitialize' | 'afterInitialize' | 'beforeClose' | 'onClose') {
    for (const { plugin, hook } of this.collectHooks(hookName)) await hook(this as never, plugin.context as never, plugin.logger as never, this.stateOf(plugin) as never)
  }

  /** Slot de estado de `plugin` neste app (criado no primeiro acesso). */
  protected stateOf(plugin: AnyPluginInstance): PluginState {
    let state = this.#states.get(plugin)
    if (!state) this.#states.set(plugin, state = new PluginState())
    return state
  }

  /** `Router` é expandido; rota sem path (Router sem `.path()` e sem `@asterflow/fs`) é recusada com aviso. */
  protected addEntry(entry: AnyRouter, base: string): void {
    if (entry instanceof Router) {
      for (const child of entry.routes) this.addEntry(child, base)
      return
    }
    if (!entry.path) {
      this.logger.warn('Route not registered (no path declared)', {
        Route: entry.name,
        Solution: 'Declare the path with `.path(\'<sub>\')` on the Router, or install @asterflow/fs so the path comes from the file.'
      })
      return
    }

    const path = joinRoutePath(base, entry.path)
    const record: RouteEntry<string, Method<MethodProps>> = { path, route: entry, methods: entry.methods, url: new Analyze(path) }
    this.#routes.push(record)
    for (const method of entry.methods) this.reminist.add(method, path, record)
  }

  /**
   * Middlewares primeiro (uma requisição recusada não paga a validação do
   * body), depois o schema e por fim o handler da rota. Uma rota com
   * `extensions.rawBody` não tem o corpo lido nem validado: fica intacto em
   * `request.getBodyStream()`.
   */
  /**
   * Lê o corpo; falha (timeout, JSON inválido...) vira `undefined` e é logada
   * em debug. `BodyTooLargeError` (`maxBodyBytes`) é relançado: vira 413.
   */
  protected async readBody(request: Request<Runtime>): Promise<unknown> {
    try {
      return await request.getBody()
    } catch (err) {
      if (this.isBodyTooLarge(err)) throw err
      this.logger.debug('Body read failed', { reason: err instanceof Error ? err.message : String(err) })
      return undefined
    }
  }

  /** `BodyTooLargeError` de `@asterflow/request` (pelo `code`: o core não depende do pacote em runtime). */
  protected isBodyTooLarge(err: unknown): err is BodyTooLargeError {
    return err instanceof Error && 'code' in err && err.code === 'BODY_TOO_LARGE'
  }

  protected async runHandler(route: Method<MethodProps>, request: Request<Runtime>, response: AsterResponse) {
    const handler: unknown = route.getHandler()
    if (typeof handler !== 'function') return

    // `@asterflow/multipart` consome o body no `onRequest` e publica em
    // `request.body`; reler depois disso falha no Bun, então tem precedência.
    // `getBody()` pode lançar de forma síncrona ou rejeitar: os dois viram `undefined`, com log.
    const rawBody = route.extensions.rawBody === true
    let body: unknown
    try {
      body = rawBody ? undefined : 'body' in request ? request.body : await this.readBody(request)
    } catch (err) {
      const limit = (err as BodyTooLargeError).limit
      // `Connection: close`: o resto do corpo não é lido; a conexão não é reaproveitada.
      return response.setHeader('Connection', 'close').payloadTooLarge(HttpErrorBody.create(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds the limit of ${limit} bytes`, { limit }))
    }

    const context: Record<string, unknown> = {}
    for (const middleware of route.middlewares) {
      const result = await middleware.onRun({ request, response, schema: body, context, next: (params) => params })
      if (isAsterResponse(result)) return result
      Object.assign(context, result)
    }

    // O handler recebe o valor parseado (com `trim`/`transform` aplicados), como `InferSchema` tipa.
    let data = body
    const schema = rawBody ? undefined : route.getSchema()
    if (schema) {
      const parsed = schema.safeParse(body)
      if (!parsed.success) {
        const issues = ValidationIssues.from(parsed.error)
        return response.validationError(HttpErrorBody.create(422, 'VALIDATION_FAILED', 'Validation failed', { issues }))
      }
      // zod expõe `data`, tsh expõe `value`.
      data = 'data' in parsed ? parsed.data : parsed.value
      response.send(data)
    }

    // `handler` é `Function` aqui: os args já foram tipados por `MethodHandler` na definição da rota.
    return handler({ ...context, instance: this, request, response, url: request.url, schema: data, plugins: this.#context })
  }
}

export type AsterFlow<Def extends AsterFlowDef = AsterFlowDef> = AsterFlowInstance<Def> & Def['extension']

export const AsterFlow: new <Drive extends AnyAdapter = Adapter<Runtime.Node>>(
  options?: AsterFlowOptions<Drive>
) => AsterFlow<MergeProps<DefaultAsterFlowDef, { drive: Drive }>> = AsterFlowInstance

export type AnyAsterflow = AsterFlowInstance<AsterFlowDef>
