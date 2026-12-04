import { adapters, TRACE_ENABLED, traceSpan, UpgradeRegistry, type Adapter, type AnyAdapter, type CloseOptions, type Runtime } from '@asterflow/adapter'
import type {
  AnyPlugin,
  AnyResolvedPlugin,
  InferPluginContext,
  InferPluginExtension,
  PluginProps,
  PluginRegistry
} from '@asterflow/plugin'
import { ClassRegistry, HookRunner, MixinPhase, Plugin, PluginConfigError } from '@asterflow/plugin'
import { BodyReadError, BodyTooLargeError, checkBodySetting, type Request } from '@asterflow/request'
import { AsterResponse, HttpErrorBody, isAsterResponse, ResponseStream } from '@asterflow/response'
import { joinRoutePath, METHODS, MiddlewareRunner, RouteInspector, Router, SchemaValidator, type AnyRouter, type Method, type MethodProps, type RouteDefinition } from '@asterflow/router'
import { Analyze, ErrorLog } from 'url-ast'
import { Reminist } from 'reminist'
import { HandlerUrl } from './HandlerUrl'
import { Logger } from './Logger'
import { RouteMatch } from './RouteMatch'
import type { AsterFlowDef, AsterFlowOptions, DefaultAsterFlowDef } from '../types/asterflow'
import type { AsterFlowApp, UseArgs, WithExtension, WithRoutes } from '../types/asterflowInternal'
import type { BuildRouteContext, BuildRoutesContext, RouteEntry } from '../types/routes'

/**
 * Lower-case router key of each known HTTP method, by its upper- and lower-case
 * spelling: `matchRoute()` skips `toLowerCase()` (a new string) for the usual methods.
 */
const METHOD_KEYS: ReadonlyMap<string, string> = new Map(METHODS.flatMap((method) => {
  const key = method.toLowerCase()
  return [[method.toUpperCase(), key], [key, key]] as const
}))

/**
 * AsterFlow application: routes, plugins and the adapter (driver) that serves them.
 *
 * Hook dispatch is delegated to a `HookRunner` and mixin compilation to a
 * `MixinPhase`, both from `@asterflow/plugin`.
 *
 * @typeParam Def - Application definition (driver, typed routes, plugin extensions).
 */
export class AsterFlowInstance<const Def extends AsterFlowDef = DefaultAsterFlowDef> {
  readonly driver!: Def['drive']
  readonly reminist!: Def['routes']
  /** Root logger of the app (`options.logger` or `new Logger()`). */
  readonly logger: Logger
  /** Mixins of this app: effective classes of `AsterResponse`, `Request`, `Adapter`... (see `@asterflow/plugin`). */
  readonly classes = new ClassRegistry()
  /** Plugins registered with `use()`, in registration order. */
  readonly #plugins: AnyResolvedPlugin[] = []
  readonly #routes: RouteEntry<string, Method<MethodProps>>[] = []
  /** Flattened `plugins` object handed to route handlers. */
  #context: Record<string, unknown> = {}
  /** Context of each plugin by name (no key collision between plugins). */
  readonly #contexts = new Map<string, Record<string, unknown>>()
  /** Orders and dispatches the hooks of every registered plugin. */
  readonly #runner: HookRunner
  /** Register, lock and upgrade phases of the plugin mixins. */
  readonly #mixins: MixinPhase
  /** Route matched per request, for the `router` of the `onSend`/`onFinal` hooks. */
  readonly #matched = new WeakMap<Request<Runtime>, RouteEntry<string, Method<MethodProps>>>()
  /** `close()` in progress (cleared when done, so a new listen/close cycle works). */
  #closing: Promise<void> | undefined = undefined
  /** `listen()` in progress: `close()` waits for it before stopping the server. */
  #listening: Promise<void> | undefined = undefined

  /**
   * @param options - Driver, root logger, body limits and proxy trust.
   * @throws {TypeError} When `driver` is not an adapter or a body limit is not a number.
   */
  constructor(options?: AsterFlowOptions<Def['drive']>) {
    const base: AnyAdapter = options?.driver ?? adapters.node
    if (typeof base.listen !== 'function') throw new TypeError('driver must be an adapter, such as adapters.bun: import { adapters } from \'@asterflow/adapter\'')
    this.logger = options?.logger ?? new Logger()
    this.#runner = new HookRunner({ instance: this, isResponse: isAsterResponse, createErrorResponse: this.#createErrorResponse.bind(this) })
    this.#mixins = new MixinPhase(this.classes)
    // `Mixin.context(this, plugin)` in the classes compiled for this app.
    this.classes.bindContext(this.#pluginContext.bind(this))
    // App-owned driver (inherits from the `adapters.*` singleton without changing it).
    const driver: AnyAdapter = Object.create(base)
    driver.logger = this.logger.child('adapter')
    driver.classes = this.classes
    // Dispatchers look the handler methods up dynamically, so mixins applied to
    // `handleRequest`/`handleSend`/`handleFinal` take effect after `listen()`.
    driver.onRequest = this.#dispatchRequest.bind(this)
    driver.onSend = this.#dispatchSend.bind(this)
    driver.onFinal = this.#dispatchFinal.bind(this)
    driver.maxBodyBytes = checkBodySetting('maxBodyBytes', options?.maxBodyBytes)
    driver.drainCap = checkBodySetting('body.drainCap', options?.body?.drainCap)
    driver.drainTimeoutMs = checkBodySetting('body.drainTimeoutMs', options?.body?.drainTimeoutMs, 'milliseconds')
    driver.bodyTimeoutMs = checkBodySetting('body.timeoutMs', options?.body?.timeoutMs, 'milliseconds')
    driver.trustProxy = options?.trustProxy
    // App-owned server state: closing one app does not stop another that shares the singleton.
    // Plain `new` (not `classes.get`): the registry still accepts mixins; `MixinPhase.upgrade` upgrades it.
    Object.assign(driver, { upgrades: new UpgradeRegistry(), handle: undefined })
    Object.assign(this, { driver, reminist: new Reminist({ keys: [...METHODS] }) })
  }

  /**
   * Driver `onRequest` callback.
   *
   * @param request - Incoming request.
   * @param response - Response prepared by the adapter.
   * @returns The response to send.
   */
  #dispatchRequest(request: Request<Runtime>, response: AsterResponse): Promise<AsterResponse> {
    return this.handleRequest(request, response)
  }

  /**
   * Driver `onSend` callback.
   *
   * @param request - Request being answered.
   * @param response - Response about to be sent.
   * @returns The response that is actually sent.
   */
  #dispatchSend(request: Request<Runtime>, response: AsterResponse): Promise<AsterResponse> {
    return this.handleSend(request, response)
  }

  /** `handleFinal` of this class: `#dispatchFinal` only skips it while no mixin or subclass replaced it. */
  static readonly #baseHandleFinal = AsterFlowInstance.prototype.handleFinal

  /**
   * Driver `onFinal` callback. Returns `undefined` (no `Promise`, no call) when
   * there is no `onFinal` hook and `handleFinal` is the original one.
   *
   * @param request - Request that was answered.
   * @param response - Response that was sent.
   * @param error - Error raised while sending, if any.
   * @returns The pending `handleFinal`, or `undefined` when it was skipped.
   */
  #dispatchFinal(request: Request<Runtime>, response: AsterResponse, error?: unknown): Promise<void> | undefined {
    // No `onFinal` hook and `handleFinal` not replaced by a mixin: nothing to run, no `Promise`.
    if (this.handleFinal === AsterFlowInstance.#baseHandleFinal && this.#runner.hooks('onFinal').length === 0) return undefined
    return this.handleFinal(request, response, error)
  }

  /**
   * Context lookup bound into the `ClassRegistry` for `Mixin.context()`.
   *
   * @param name - Plugin name.
   * @returns The plugin context, or `undefined` when not registered.
   */
  #pluginContext(name: string): Record<string, unknown> | undefined {
    return this.#contexts.get(name)
  }

  /**
   * Standard 500 used when an `onSend` hook throws.
   *
   * @param err - The error thrown by the hook.
   * @returns A fresh 500 response.
   */
  #createErrorResponse(err: unknown): AsterResponse {
    return new (this.classes.get(AsterResponse))().internalServerError(HttpErrorBody.internal(err))
  }

  /**
   * Registered routes (one item per `Method`, with final path and HTTP methods),
   * in registration order. Used by introspection plugins (e.g. `@asterflow/openapi`).
   *
   * @returns The route entries.
   */
  routes(): readonly RouteEntry<string, Method<MethodProps>>[] {
    return this.#routes
  }

  /**
   * Context of a registered plugin, without collisions with other plugins (the
   * `plugins` object of handlers is flattened: on equal keys the last one wins).
   * With the `Plugin` itself the result is typed; with a name it is generic.
   * `derive`/`decorate` values exist after `listen()`.
   *
   * By name, without importing the plugin (avoids circular imports): declare the
   * type in `PluginRegistry`
   * (`declare module '@asterflow/plugin' { interface PluginRegistry { cookie: CookieConfig } }`).
   * Inside any hook use `args.instance.plugin(otherPlugin)`.
   * Overload order: `Plugin`, `{ name, context }` instance, `PluginRegistry`
   * name, any name (the generic one last).
   *
   * @param target - Plugin, resolved instance or plugin name.
   * @returns The plugin context, or `undefined` for an unregistered plugin.
   */
  plugin<P extends AnyPlugin>(plugin: P): InferPluginContext<P> | undefined
  plugin<I extends { name: string, context: object }>(instance: I): I['context'] | undefined
  plugin<N extends keyof PluginRegistry & string>(name: N): PluginRegistry[N] | undefined
  plugin(name: string): Record<string, unknown> | undefined
  plugin(target: { name: string } | string): unknown {
    return this.#contexts.get(typeof target === 'string' ? target : target.name)
  }

  /**
   * Route for `method` + `pathname`, as core routing picks it: the exact
   * method; `HEAD` without its own route falls back to `GET` (RFC 9110
   * §9.3.2: the body is not sent); finally an `'all'` route. A specific method
   * wins over `'all'` on the same path.
   *
   * @param method - HTTP method.
   * @param pathname - Request path.
   * @returns The matched entry, or `undefined`.
   */
  findRoute(method: string, pathname: string): RouteEntry<string, Method<MethodProps>> | undefined {
    return this.matchRoute(method, pathname)?.entry
  }

  /**
   * Like `findRoute()`, but with path params: returns a `RouteMatch` (`entry`,
   * `route`, `params`, `url`) using the same parser `handleRequest` applies (it
   * is the same object). A query string in `pathname` is accepted: it is
   * ignored for matching, `match.pathname` comes without it and `match.target`
   * keeps the raw value. Works before `listen()`.
   *
   * @param method - HTTP method.
   * @param pathname - Request path, optionally with a query string.
   * @returns The match, or `undefined` when no route matches.
   */
  matchRoute(method: string, pathname: string): RouteMatch | undefined {
    const lower = METHOD_KEYS.get(method) ?? method.toLowerCase()
    const path = RouteMatch.stripQuery(pathname)
    const entry = this.#findEntry(lower, path)
      ?? (lower === 'head' ? this.#findEntry('get', path) : undefined)
      ?? (lower === 'all' ? undefined : this.#findEntry('all', path))
    return entry ? new RouteMatch(entry, pathname, path) : undefined
  }

  /**
   * Route stored for one method key and a query-less path.
   *
   * @param key - Lower-case method key (`get`, `all`...).
   * @param path - Path without query string.
   * @returns The stored entry, or `undefined`.
   */
  #findEntry(key: string, path: string): RouteEntry<string, Method<MethodProps>> | undefined {
    return this.reminist.find(key, path)?.node?.store
  }

  /**
   * Registers a `Method` or expands a `Router` at the root.
   *
   * @param route - Method or router.
   * @returns The app, typed with the new routes.
   */
  controller<const Route extends AnyRouter>(route: Route): WithRoutes<Def, BuildRouteContext<Route>>
  controller(route: AnyRouter): unknown {
    this.addEntry(route, '/')
    return this
  }

  /**
   * Registers several controllers under a common `basePath`.
   *
   * @param options - Base path and controllers.
   * @returns The app, typed with the new routes.
   */
  middleware<const BasePath extends string, const Routes extends readonly AnyRouter[]>(
    options: { basePath: BasePath, controllers: Routes }
  ): WithRoutes<Def, BuildRoutesContext<BasePath, Routes>>
  middleware({ basePath, controllers }: { basePath: string, controllers: readonly AnyRouter[] }): unknown {
    for (const route of controllers) this.addEntry(route, basePath)
    return this
  }

  /**
   * Removed in 3.0: it only throws, with the replacement.
   *
   * @param removed - Not accepted; use `app.controller(new Method({ path }).type('post').handler(...))`.
   * @throws Always.
   */
  method(...removed: never[]): never
  method(): never {
    throw new Error('app.method() was removed in AsterFlow 3.0. Replace app.method(\'post\', { path: \'/users\', schema, handler }) with app.controller(new Method({ path: \'/users\' }).type(\'post\').schema(schema).handler(handler)), with Method from @asterflow/router. See https://github.com/AsterFlow/AsterFlow/blob/main/docs/migration/2.x-to-3.0.md')
  }

  /**
   * Removed in 3.0: it only throws, with the replacement.
   *
   * @param removed - Not accepted; use `app.middleware({ basePath, controllers })` or `new Router({ path })`.
   * @throws Always.
   */
  router(...removed: never[]): never
  router(): never {
    throw new Error('app.router() was removed in AsterFlow 3.0. Build one Method per verb and register them together: app.middleware({ basePath: \'/users\', controllers: [new Method({ path: \'/\' }).type(\'get\').handler(list), new Method({ path: \'/\' }).type(\'post\').handler(create)] }), with Method from @asterflow/router. See https://github.com/AsterFlow/AsterFlow/blob/main/docs/migration/2.x-to-3.0.md')
  }

  /**
   * Registers a plugin: builds a `ResolvedPlugin`, registers its mixins and
   * hooks and assigns its `.extends()` members onto the app.
   *
   * @param plugin - The plugin builder.
   * @param config - Plugin config (required when the plugin declares required keys).
   * @returns The app, typed with the plugin extension.
   * @throws {TypeError} When `plugin` is not a plugin (an Express middleware, a missing import).
   */
  use<Plug extends Plugin<PluginProps>>(plugin: Plug, ...config: UseArgs<Def, Plug>): WithExtension<Def, InferPluginExtension<Plug>>
  use(plugin: AnyPlugin, config?: Record<string, unknown>): unknown {
    if (typeof plugin?.build !== 'function') throw new TypeError('app.use() expects a plugin created with Plugin.create()')
    // With another config it is a second use on purpose (e.g. `@asterflow/static` with two prefixes).
    if (config === undefined && this.#contexts.has(plugin.name)) {
      this.logger.warn('Plugin registered more than once: its hooks run once per registration', {
        Plugin: plugin.name,
        Solution: 'Remove the repeated app.use()'
      })
    }
    const resolved = plugin.build({ config, logger: this.logger.child(plugin.name) })
    this.#mixins.register(resolved)
    this.#plugins.push(resolved)
    this.#runner.add(resolved)
    this.#contexts.set(resolved.name, resolved.context)
    Object.assign(this, resolved.extend(this))
    return this
  }

  /**
   * Resolves plugin contexts and starts the server between `beforeInitialize`
   * and `afterInitialize`.
   *
   * @param args - Arguments of the driver `listen`.
   * @throws When the app is already listening (or starting): call `close()` first.
   * Also when a route has no handler or uses a plugin that is not registered, when the server cannot start (port in use) or a lifecycle hook fails: a
   * rejected `listen()` never leaves the server up.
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
   * Stops the server: plugin `beforeClose`, `driver.close()` and `onClose`.
   * Hooks run even without `listen()`. A `listen()` still in progress is
   * awaited first (the server it starts is closed too). Concurrent calls get
   * the same `Promise`; once it settles, a new `close()` runs again (repeated
   * listen/close cycles work, and a failed `close()` can be retried). A hook that
   * throws does not stop the others: the server stops, `onClose` runs and the
   * `Promise` then rejects with the error (an `AggregateError` for several).
   *
   * @param options - Driver close options.
   * @returns Resolves when the app is closed.
   */
  close(options?: CloseOptions): Promise<void> {
    this.#closing ??= this.#runClose(options)
    return this.#closing
  }

  /**
   * Body of `close()`.
   *
   * @param options - Driver close options.
   */
  async #runClose(options?: CloseOptions): Promise<void> {
    try {
      // A failed `listen()` was already reported to its caller.
      await Promise.allSettled([this.#listening])
      const errors: unknown[] = []
      const collect = (err: unknown): void => { errors.push(...(err instanceof AggregateError ? err.errors : [err])) }
      await this.#runner.run('beforeClose', {}).catch(collect)
      let stopped = true
      await this.driver.close(options).catch((err: unknown) => {
        stopped = false
        collect(err)
      })
      // A server that did not stop keeps serving: its resources are released by the `close()` that succeeds.
      if (stopped) await this.#runner.run('onClose', {}).catch(collect)
      if (errors.length > 0) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'The app closed with errors')
    } finally {
      this.#closing = undefined
    }
  }

  /**
   * Body of `listen()`: mixins, plugin contexts and the driver `listen`.
   *
   * @param args - Arguments of the driver `listen`.
   */
  protected async start(args: Parameters<Def['drive']['listen']>): Promise<void> {
    this.#mixins.upgrade({
      instance: this,
      driver: this.driver,
      upgrades: this.driver.upgrades,
      loggers: this.#loggers()
    })

    PluginConfigError.check(this.#plugins)
    for (const { path, definition } of this.#routes) this.#checkRoute(path, definition)
    await this.#mergeContexts()

    await this.#runner.run('beforeInitialize', {})
    try {
      await Reflect.apply(this.driver.listen, this.driver, args)
      await this.#runner.run('afterInitialize', {})
    } catch (err) {
      // The caller of a rejected `listen()` assumes nothing is running.
      await this.driver.close({ force: true }).catch((failure: unknown) => this.logger.error('Failed to stop the server after a failed listen()', failure))
      throw err
    }
  }

  /**
   * Refuses a route nobody answers, and one that uses a plugin (`servedBy`, `requiredPlugins`)
   * that is not registered: its guard would be skipped silently.
   *
   * @param path - Full path.
   * @param definition - Route definition.
   * @throws When the route cannot be served as it was declared.
   */
  #checkRoute(path: string, definition: RouteDefinition<MethodProps>): void {
    const { servedBy, requiredPlugins = [] } = definition.extensions
    const route = `Route ${definition.methods.join('|').toUpperCase()} ${path}`
    if (servedBy === undefined && typeof definition.handler !== 'function') throw new Error(`${route} has no handler: finish it with .handler(fn)`)
    const missing = [servedBy, ...requiredPlugins].find((name) => name !== undefined && !this.#contexts.has(name))
    if (missing !== undefined) throw new Error(`${route} uses the plugin "${missing}", which is not registered: call app.use(...) with it before listen()`)
  }

  /**
   * Every logger the mixins upgrade: the root logger, the driver logger (when
   * set) and the logger of each plugin.
   *
   * @returns The loggers (duplicates are upgraded once by `MixinPhase`).
   */
  #loggers(): object[] {
    const loggers: object[] = [this.logger]
    if (this.driver.logger) loggers.push(this.driver.logger)
    for (const plugin of this.#plugins) loggers.push(plugin.logger)
    return loggers
  }

  /**
   * Resolves every plugin context and flattens them into the `plugins` object
   * of handlers, warning on key collisions between plugins. Plugins created
   * with `flatten: false` are only reachable through `app.plugin(plugin)`.
   */
  async #mergeContexts(): Promise<void> {
    /** Owner of each key of the flattened `plugins` object. */
    const owners = new Map<string, string>()
    for (const plugin of this.#plugins) {
      await plugin.resolve()
      if (!plugin.flatten) continue
      const context: Record<string, unknown> = plugin.context
      for (const key of Object.keys(context)) {
        const owner = owners.get(key)
        // An equal value (e.g. the same `creator`/`version` in all official plugins) is not a real conflict.
        if (owner !== undefined && owner !== plugin.name && !Object.is(this.#context[key], context[key])) {
          this.logger.warn('Plugin context key collision in the flattened `plugins` object', {
            Key: key,
            Plugins: `${owner}, ${plugin.name}`,
            Solution: `"${plugin.name}" wins; read each context with app.plugin(plugin), or create one of them with Plugin.create({ name, flatten: false })`
          })
        }
        owners.set(key, plugin.name)
      }
      Object.assign(this.#context, context)
    }
  }

  /**
   * Routes one request: `onRequest` hooks (a returned response short-circuits),
   * route matching (404), param parsing (400), the handler (500 on error) and
   * the `onResponse` hooks. An `AsterResponse` returned or thrown by the handler or
   * by a middleware is the response; otherwise the injected one is. A `BodyReadError` they
   * throw (from `getBodyStream()`) is answered as when the core reads the body.
   *
   * @param request - Incoming request.
   * @param response - Response to fill.
   * @returns The response to send.
   */
  protected async handleRequest(request: Request<Runtime>, response: AsterResponse = new (this.classes.get(AsterResponse))()): Promise<AsterResponse> {
    let spanStart = TRACE_ENABLED ? performance.now() : 0
    const match = this.matchRoute(request.getMethod(), request.getPathname())
    const entry = match?.entry
    // Only the `onSend`/`onFinal` hooks read it back: without any, no `WeakMap` entry per request.
    if (entry && (this.#runner.hooks('onSend').length > 0 || this.#runner.hooks('onFinal').length > 0)) this.#matched.set(request, entry)
    if (TRACE_ENABLED) spanStart = traceSpan('match', spanStart)

    const early = this.#runner.hooks('onRequest').length === 0 ? undefined : await this.#runner.run('onRequest', { router: entry, match, request, response })
    if (TRACE_ENABLED) spanStart = traceSpan('onRequest', spanStart)
    if (early) return early

    if (!match) return response.notFound(HttpErrorBody.create(404, 'ROUTE_NOT_FOUND', `Unable to find route: ${request.getPathname()}`))
    // Only param parse errors become 400 `AST_ERROR`; handler errors stay 500.
    if (match.isTemplated) {
      try {
        // Single source: `request.url`/params come from the same `RouteMatch` as `matchRoute()`.
        // `parse()` forces parsing NOW, so an invalid value becomes 400 here and not 500 inside the handler.
        match.parse()
        request.url = match.url
        if (TRACE_ENABLED) spanStart = traceSpan('parse', spanStart)
      } catch (err) {
        this.logger.debug('Invalid route params', { Reason: err instanceof Error ? err.message : String(err), Method: request.getMethod(), Path: request.getPathname() })
        return this.#errorResponse(response, err)
      }
    }
    let current = response
    try {
      let returned: unknown
      try {
        returned = await this.runHandler(match.entry.definition, request, response)
      } catch (err) {
        if (isAsterResponse(err)) returned = err
        else if (BodyReadError.is(err)) returned = this.#refuseUnreadBody(response, err)
        else throw err
      }
      if (TRACE_ENABLED) spanStart = traceSpan('handler', spanStart)
      if (isAsterResponse(returned) && returned !== response) {
        current = returned
        // The injected response is dropped: a stream body prepared on it is released.
        if (response.body !== returned.body) this.#discardBody(response.body)
      }
      if (this.#runner.hooks('onResponse').length > 0) await this.#runner.run('onResponse', { router: entry, match, request, response: current })
      if (TRACE_ENABLED) traceSpan('onResponse', spanStart)
      return current
    } catch (err) {
      this.logger.error('Request handler failed', err, { Method: request.getMethod(), Path: request.getPathname() })
      // A deliberately thrown `ErrorLog` stays 400; a plain `Error` (even in the
      // url-parser `Error [E_...]` format) is not converted here: it stays 500.
      // The body prepared before the failure will never be sent: a stream is released.
      const pending = current.body
      this.#errorResponse(current, err)
      this.#discardBody(pending)
      return current
    }
  }

  /**
   * Releases a stream body that will not be sent (idempotent for `FileBody`).
   *
   * @param body - Response body.
   */
  #discardBody(body: unknown): void {
    if (ResponseStream.isStream(body)) void ResponseStream.discard(body)
  }

  /**
   * Fills `response` with a 400 (`ErrorLog`) or a standard 500.
   *
   * @param response - Response to fill.
   * @param err - The error.
   * @returns The same response.
   */
  #errorResponse(response: AsterResponse, err: unknown) {
    return err instanceof ErrorLog
      ? response.badRequest(HttpErrorBody.create(400, 'AST_ERROR', err.message, { code: err.code, ...err.param !== undefined && { param: err.param }, start: err.start, end: err.end }))
      : response.internalServerError(HttpErrorBody.internal(err))
  }

  /**
   * `onSend` hooks for every response leaving through the adapter (pipeline
   * strategy of `HookRunner`): a returned `AsterResponse` replaces the current
   * one; a hook that throws is logged and the response becomes the standard
   * 500, which continues through the remaining hooks; `{ final: true }` hooks
   * run last.
   *
   * @param request - Request being answered.
   * @param response - Response about to be sent.
   * @returns The response that is actually sent.
   */
  protected handleSend(request: Request<Runtime>, response: AsterResponse): Promise<AsterResponse> {
    return this.#runner.run('onSend', { router: this.#matched.get(request), request, response })
  }

  /**
   * `onFinal` hooks, after sending, with the response that actually left
   * (settled strategy: a hook that throws is logged and the next ones still run).
   *
   * @param request - Request that was answered.
   * @param response - Response that was sent.
   * @param error - Error raised while sending, if any.
   */
  protected async handleFinal(request: Request<Runtime>, response: AsterResponse, error?: unknown): Promise<void> {
    await this.#runner.run('onFinal', { router: this.#matched.get(request), request, response, error })
  }

  /**
   * Registers a route. A `Router` is expanded; a route without a path (neither
   * declared nor set by `@asterflow/fs`) is refused with a warning.
   *
   * @param entry - Method or router.
   * @param base - Base path.
   * @throws When the path template is invalid, when the same method and path are
   * already registered, when the path conflicts with another route (Reminist),
   * when a `Router` has no routes or, after `listen()`, when the route uses a plugin that is not registered.
   */
  protected addEntry(entry: AnyRouter, base: string): void {
    if (entry instanceof Router) {
      const { routes } = RouteInspector.inspect(entry)
      if (routes.length === 0) throw new Error('A Router is a group and this one has no routes: register routes with group.path(\'/sub\').handler(fn) before app.controller(group)')
      for (const child of routes) this.addEntry(child, base)
      return
    }
    const def = RouteInspector.inspect(entry)
    if (!def.path) {
      this.logger.warn('Route not registered (no path declared)', {
        Route: def.name,
        Solution: 'Declare the path: `new Method({ path: \'/users\' })`, or `.path(\'<sub>\')` on a Router. With @asterflow/fs it comes from the file.'
      })
      return
    }

    const path = joinRoutePath(base, def.path)
    // Reminist indexes paths, not query templates: `?fields.string` is url-ast
    // grammar, not part of the path. Without this, a route with a query
    // becomes the static key `/s?x` and never matches `/s`.
    const routePath = RouteMatch.stripQuery(path)
    const url = new Analyze(path)
    const [invalid] = url.errors
    if (invalid) throw new Error(`Invalid route path "${path}": ${invalid.message}`, { cause: invalid })
    for (const method of def.methods) {
      const existing = this.#findEntry(method, routePath)
      if (existing && RouteMatch.stripQuery(existing.path) === routePath) throw new Error(`Route already registered: ${method.toUpperCase()} ${routePath}. Remove one of the two declarations or change its path or method`)
    }
    const record: RouteEntry<string, Method<MethodProps>> = { path, route: entry, definition: def, methods: def.methods, url }
    // `listen()` already checked the others, and plugins can no longer be registered.
    if (this.#mixins.stage !== 'register') this.#checkRoute(path, def)
    for (const method of def.methods) this.reminist.add(method, routePath, record)
    this.#routes.push(record)
  }

  /**
   * Reads the body. One that a hook already took (as a stream, or from the native
   * request) is `undefined`: whoever took it publishes the result.
   *
   * @param request - Incoming request.
   * @returns The parsed body, or `undefined`.
   * @throws {BodyReadError} When the body is too large, malformed, cut or too slow.
   */
  protected async readBody(request: Request<Runtime>): Promise<unknown> {
    try {
      return await request.getBody()
    } catch (err) {
      if (BodyReadError.is(err)) throw err
      this.logger.debug('Body not available', { reason: err instanceof Error ? err.message : String(err) })
      return undefined
    }
  }

  /**
   * Refuses a body that failed while the handler was reading it, and releases the stream body the
   * handler had prepared.
   *
   * @param response - Response to fill.
   * @param err - Why the read failed.
   * @returns The same response.
   */
  #refuseUnreadBody(response: AsterResponse, err: BodyReadError): AsterResponse {
    const pending = response.body
    this.#refuseBody(response, err)
    this.#discardBody(pending)
    return response
  }

  /**
   * Fills `response` with the refusal of a body that could not be read.
   *
   * @param response - Response to fill.
   * @param err - Why the read failed.
   * @returns The same response.
   */
  #refuseBody(response: AsterResponse, err: BodyReadError): AsterResponse {
    // Only a malformed body was read to the end; otherwise the rest is not read and the connection is not reused.
    if (err.code !== 'INVALID_BODY') response.setHeader('Connection', 'close')
    if (!BodyTooLargeError.is(err)) return response.status(err.status).json(HttpErrorBody.create(err.status, err.code, err.message))
    return response.payloadTooLarge(HttpErrorBody.create(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds the limit of ${err.limit} bytes`, { limit: err.limit }))
  }

  /**
   * Runs a route: reads the body, then runs the middlewares, the schema and
   * finally the route handler. To refuse a request before its body is read, use an
   * `onRequest` hook. A route with `extensions.rawBody` has its body neither read
   * nor validated: it stays intact in `request.getBodyStream()`.
   *
   * @param def - Route definition.
   * @param request - Incoming request.
   * @param response - Response to fill.
   * @returns The handler or middleware result (a 4xx response when the body is refused).
   */
  protected async runHandler(def: RouteDefinition<MethodProps>, request: Request<Runtime>, response: AsterResponse): Promise<unknown> {
    const handler: unknown = def.handler
    if (typeof handler !== 'function') return

    // `@asterflow/multipart` consumes the body in `onRequest` and publishes it on
    // `request.body`; reading again afterwards fails on Bun, so it takes precedence.
    const rawBody = def.extensions.rawBody === true
    let body: unknown
    try {
      body = rawBody ? undefined : 'body' in request ? request.body : await this.readBody(request)
    } catch (err) {
      if (!BodyReadError.is(err)) throw err
      return this.#refuseBody(response, err)
    }

    // No context object at all for a route without middlewares (the common case).
    let context: Record<string, unknown> | undefined
    if (def.middlewares.length > 0) {
      const outcome = await MiddlewareRunner.run(def, { request, response, body })
      if (outcome.response) return outcome.response
      context = outcome.context
    }

    // The handler receives the parsed values (with `trim`/`transform` applied), as `InferSchema` types them.
    let paramsData: unknown
    if (def.params) {
      const raw = request.url.getParams()
      const input = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}
      const result = SchemaValidator.validate(def.params, input)
      if (!result.success) return response.validationError(HttpErrorBody.create(422, 'VALIDATION_FAILED', 'Validation failed', { issues: result.issues }))
      paramsData = result.data
    }

    let queryData: unknown
    if (def.query) {
      const result = SchemaValidator.validate(def.query, AsterFlowInstance.#readQuery(request))
      if (!result.success) return response.validationError(HttpErrorBody.create(422, 'VALIDATION_FAILED', 'Validation failed', { issues: result.issues }))
      queryData = result.data
    }

    let data = body
    const schema = rawBody ? undefined : def.schema
    if (schema) {
      const result = SchemaValidator.validate(schema, body)
      if (!result.success) return response.validationError(HttpErrorBody.create(422, 'VALIDATION_FAILED', 'Validation failed', { issues: result.issues }))
      data = result.data
    }

    // `handler` is a `Function` here: its args were already typed by `MethodHandler` in the route definition.
    // `url` stays lazy (see `HandlerUrl`): a handler that never reads it does not pay for the URL parse.
    // Without middlewares there is no context to spread: one literal, no spread copy.
    const plugins = this.#context
    const args: {
      instance: AsterFlowInstance<Def>
      request: Request<Runtime>
      response: AsterResponse
      schema: unknown
      plugins: Record<string, unknown>
      params?: unknown
      query?: unknown
      [key: string]: unknown
    } = context === undefined
      ? { instance: this, request, response, schema: data, plugins }
      : { ...context, instance: this, request, response, schema: data, plugins }
    if (def.params) args.params = paramsData
    if (def.query) args.query = queryData
    return handler(HandlerUrl.define(args))
  }

  /**
   * Plain query object from `request.getSearch()`: single keys become strings,
   * repeated keys (`?a=1&a=2`) become `string[]`. Uses `Object.defineProperty` so
   * reserved keys such as `__proto__` cannot mutate the prototype.
   */
  static #readQuery(request: Request<Runtime>): Record<string, string | string[]> {
    const search = request.getSearch()
    if (!search) return {}
    const out: Record<string, string | string[]> = {}
    for (const [key, value] of new URLSearchParams(search)) {
      if (!Object.hasOwn(out, key)) {
        Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
      } else {
        const existing = out[key]
        if (Array.isArray(existing)) existing.push(value)
        else if (existing !== undefined) out[key] = [existing, value]
      }
    }
    return out
  }
}

/**
 * AsterFlow application: the instance plus the plugin extensions of `Def`.
 * Alias kept here only to merge type and value under the same name `AsterFlow`
 * (the definition lives in `types/asterflowInternal.ts`).
 *
 * @typeParam Def - Application definition.
 */
export type AsterFlow<Def extends AsterFlowDef = AsterFlowDef> = AsterFlowApp<Def>

/** Constructor of the AsterFlow application (see `AsterFlowInstance`). */
export const AsterFlow: new <Drive extends AnyAdapter = Adapter<Runtime.Node>>(
  options?: AsterFlowOptions<Drive>
  // Plain literal (no MergeProps/Omit): the chain starts flat; see test-d/ts-depth.test-d.ts (IsFlatDef).
) => AsterFlowApp<{ drive: Drive, routes: DefaultAsterFlowDef['routes'], extension: DefaultAsterFlowDef['extension'] }> = AsterFlowInstance
