import { adapters, UpgradeRegistry, type Adapter, type AnyAdapter, type CloseOptions, type Runtime } from '@asterflow/adapter'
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
import { Method, Routes, type AnyRouter, type MethodProps, type RouteDefinition, type RouteEntry } from '@asterflow/router'
import { ErrorLog } from 'url-ast'
import { Logger } from './Logger'
import type { AsterFlowDef, AsterFlowOptions, DefaultAsterFlowDef } from '../types/asterflow'
import type { AsterFlowApp, UseArgs, WithExtension, WithRoutes } from '../types/asterflowInternal'
import type { BuildRouteContext, BuildRoutesContext } from '../types/routes'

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
  /** Route table: registration (`add`), lookup (`find`, `match`) and introspection (`list`). */
  readonly routes!: Def['routes']
  /** Root logger of the app (`options.logger` or `new Logger()`). */
  readonly logger: Logger
  /** Mixins of this app: effective classes of `AsterResponse`, `Request`, `Adapter`... (see `@asterflow/plugin`). */
  readonly classes = new ClassRegistry()
  /** Plugins registered with `use()`, in registration order. */
  readonly #plugins: AnyResolvedPlugin[] = []
  /** Flattened `plugins` object handed to route handlers. */
  #context: Record<string, unknown> = {}
  /** Context of each plugin by name (no key collision between plugins). */
  readonly #contexts = new Map<string, Record<string, unknown>>()
  /** Orders and dispatches the hooks of every registered plugin. */
  readonly #runner: HookRunner
  /** Register, lock and upgrade phases of the plugin mixins. */
  readonly #mixins: MixinPhase
  /** Route matched per request, for the `router` of the `onSend`/`onFinal` hooks. */
  readonly #matched = new WeakMap<Request<Runtime>, RouteEntry>()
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
    // Before `listen()` the plugin of a route may still be registered: `start()` checks those routes.
    const check = (entry: RouteEntry): void => { if (this.#mixins.stage !== 'register') this.#checkRoute(entry) }
    Object.assign(this, { driver, routes: new Routes({ logger: this.logger, check }) })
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
   * Registers a `Method` or expands a `Router` at the root.
   *
   * @param route - Method or router.
   * @returns The app, typed with the new routes.
   */
  controller<const Route extends AnyRouter>(route: Route): WithRoutes<Def, BuildRouteContext<Route>>
  controller(route: AnyRouter): unknown {
    this.routes.add(route)
    return this
  }

  /**
   * Registers several controllers under a common `basePath`.
   *
   * @param options - Base path and controllers.
   * @returns The app, typed with the new routes.
   */
  middleware<const BasePath extends string, const Controllers extends readonly AnyRouter[]>(
    options: { basePath: BasePath, controllers: Controllers }
  ): WithRoutes<Def, BuildRoutesContext<BasePath, Controllers>>
  middleware({ basePath, controllers }: { basePath: string, controllers: readonly AnyRouter[] }): unknown {
    for (const route of controllers) this.routes.add(route, basePath)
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
    // Not one of the fixed `MixinTargets`; upgrading again on a later `listen()` changes nothing.
    this.classes.upgrade(this.routes)

    PluginConfigError.check(this.#plugins)
    for (const entry of this.routes.list()) this.#checkRoute(entry)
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
   * @param entry - Registered route.
   * @throws When the route cannot be served as it was declared.
   */
  #checkRoute({ path, definition }: RouteEntry): void {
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
   * by a middleware is the response; otherwise the injected one is. A `BodyReadError`, from
   * the body read or from a handler that reads `getBodyStream()`, is answered with its status.
   *
   * @param request - Incoming request.
   * @param response - Response to fill.
   * @returns The response to send.
   */
  protected async handleRequest(request: Request<Runtime>, response: AsterResponse = new (this.classes.get(AsterResponse))()): Promise<AsterResponse> {
    const match = this.routes.match(request.getMethod(), request.getPathname())
    const entry = match?.entry
    // Only the `onSend`/`onFinal` hooks read it back: without any, no `WeakMap` entry per request.
    if (entry && (this.#runner.hooks('onSend').length > 0 || this.#runner.hooks('onFinal').length > 0)) this.#matched.set(request, entry)

    const early = this.#runner.hooks('onRequest').length === 0 ? undefined : await this.#runner.run('onRequest', { router: entry, match, request, response })
    if (early) return early

    if (!match) return response.notFound(HttpErrorBody.create(404, 'ROUTE_NOT_FOUND', `Unable to find route: ${request.getPathname()}`))
    // Only param parse errors become 400 `AST_ERROR`; handler errors stay 500.
    if (match.templated) {
      try {
        // `parse()` forces parsing NOW, so an invalid value becomes 400 here and not 500 inside the handler.
        match.parse()
        request.url = match.url
      } catch (err) {
        this.logger.debug('Invalid route params', { Reason: err instanceof Error ? err.message : String(err), Method: request.getMethod(), Path: request.getPathname() })
        return this.#errorResponse(response, err)
      }
    }
    let current = response
    try {
      let returned: unknown
      try {
        returned = await this.run(match.entry.definition, request, response)
      } catch (err) {
        if (isAsterResponse(err)) returned = err
        else if (BodyReadError.is(err)) returned = this.#refuse(response, err)
        else throw err
      }
      if (isAsterResponse(returned) && returned !== response) {
        current = returned
        // The injected response is dropped: a stream body prepared on it is released.
        if (response.body !== returned.body) this.#discard(response.body)
      }
      if (this.#runner.hooks('onResponse').length > 0) await this.#runner.run('onResponse', { router: entry, match, request, response: current })
      return current
    } catch (err) {
      this.logger.error('Request handler failed', err, { Method: request.getMethod(), Path: request.getPathname() })
      // A deliberately thrown `ErrorLog` stays 400; a plain `Error` (even in the
      // url-parser `Error [E_...]` format) is not converted here: it stays 500.
      // The body prepared before the failure will never be sent: a stream is released.
      const pending = current.body
      this.#errorResponse(current, err)
      this.#discard(pending)
      return current
    }
  }

  /**
   * Releases a stream body that will not be sent (idempotent for `FileBody`).
   *
   * @param body - Response body.
   */
  #discard(body: unknown): void {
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
   * Runs the matched route with `Method.run()`. Kept on the app because mixins wrap
   * instance methods only: this is where a plugin wraps the whole route execution.
   *
   * @param definition - Matched route.
   * @param request - Incoming request.
   * @param response - Response to fill.
   * @returns What the route returned.
   */
  protected run(definition: RouteDefinition<MethodProps>, request: Request<Runtime>, response: AsterResponse): Promise<unknown> {
    return Method.run(definition, { instance: this, request, response, plugins: this.#context })
  }

  /**
   * Answers a body that could not be read, and releases the stream body already prepared.
   *
   * @param response - Response to fill.
   * @param err - Why the read failed.
   * @returns The same response.
   */
  #refuse(response: AsterResponse, err: BodyReadError): AsterResponse {
    const pending = response.body
    // Only a malformed body was read to the end; otherwise the rest is not read and the connection is not reused.
    if (err.code !== 'INVALID_BODY') response.setHeader('Connection', 'close')
    if (BodyTooLargeError.is(err)) response.payloadTooLarge(HttpErrorBody.create(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds the limit of ${err.limit} bytes`, { limit: err.limit }))
    else response.status(err.status).json(HttpErrorBody.create(err.status, err.code, err.message))
    this.#discard(pending)
    return response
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
