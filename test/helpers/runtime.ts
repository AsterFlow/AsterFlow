import { HttpErrorBody } from '../../packages/response/src/index'
import { Adapter, Runtime, type AdapterOptions } from '../../core/src/index'

/**
 * Serves `app` with the code of `runtime`, whatever the process runs on (Bun runs the
 * Node.js code over its `node:http`). Test-only: apps always use the runtime of the process.
 *
 * @param app - App before `listen()`.
 * @param runtime - Runtime whose code serves the app.
 * @returns The same app.
 */
/** Runtime by value or name. */
export type RuntimeName = Runtime | `${Runtime}`

export function on<App extends { adapter: Adapter }>(app: App, runtime: RuntimeName): App {
  Object.assign(app.adapter, { runtime })
  return app
}

/**
 * Makes `listen()` start no server: requests reach the app through `app.adapter.dispatch()`.
 *
 * @param app - App before `listen()`.
 * @param runtime - Runtime the requests come from.
 * @returns The same app.
 */
export function offline<App extends { adapter: Adapter }>(app: App, runtime: RuntimeName = Runtime.Node): App {
  Object.assign(app.adapter, { runtime, listen: async () => {} })
  return app
}

/** `app.server` of an app served by Bun (`on(app, 'bun')` or the default under `bun test`). */
export function bunServer(app: { adapter: Adapter }): Bun.Server<unknown> {
  return app.adapter.server as Bun.Server<unknown>
}

/** `app.server` of an app served by the Node.js code (`on(app, 'node')`). */
export function nodeServer(app: { adapter: Adapter }): import('node:http').Server {
  return app.adapter.server as import('node:http').Server
}

/**
 * Adapter outside an app: it answers 404, sends every response as is and logs to the `console`.
 * `listen()` starts no server unless `options.listen` is given.
 *
 * @param runtime - Runtime the requests come from.
 * @param options - Hooks and settings that replace the defaults.
 */
export function standalone(runtime: RuntimeName = Runtime.Node, options: Partial<AdapterOptions> = {}): Adapter {
  const adapter = new Adapter({
    logger: console,
    classes: { get: (base) => base },
    limits: Object.freeze({}),
    onRequest: (_request, response) => response.notFound(HttpErrorBody.create(404, 'ROUTE_NOT_FOUND', 'Unable to find route')),
    onSend: (_request, response) => response,
    onFinal: () => {},
    ...options
  })
  return Object.assign(adapter, { runtime, listen: async () => {} })
}

