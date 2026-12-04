import { createExpressRequest, Request as AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import type { Express, NextFunction, Request, Response as ExResponse } from 'express'
import { Adapter } from '../controllers/Adapter'
import { Runtime } from '../types/adapter'
import type { ExpressRouterShape, ListenCallback } from '../types/express'
import { AdapterErrors } from '../utils/errorHandler'
import { NodeServer } from '../utils/NodeServer'

/** Detects body parsers (`express.json()`, `urlencoded`, `text`, `raw`) already mounted on the app. */
class ExpressParsers {
  static readonly names = new Set(['jsonParser', 'urlencodedParser', 'textParser', 'rawParser'])

  static active(instance: Express): boolean {
    const router = (instance as ExpressRouterShape).router
    return (router?.stack ?? []).some((layer) => layer.name !== undefined && ExpressParsers.names.has(layer.name))
  }
}

export default new Adapter({
  runtime: Runtime.Express,
  listen(instance: Express, ...params) {
    // `net` only uses the last function as the callback: the user's one is taken
    // out of the arguments and called here (with the error, if `listen` fails).
    const last: unknown = params.at(-1)
    const callback = typeof last === 'function' ? last as ListenCallback : undefined
    const args = (callback ? params.slice(0, -1) : params) as unknown[]

    const conflict = this.alreadyListening()
    if (conflict) {
      callback?.(conflict)
      return Promise.reject(conflict)
    }

    if (typeof instance?.use !== 'function' || typeof instance.listen !== 'function') {
      const error = new TypeError('adapters.express needs your app: app.listen(express(), 3000)')
      callback?.(error)
      return Promise.reject(error)
    }

    // AsterFlow answers for this app: no `X-Powered-By: Express` (stack leak).
    if (typeof instance.disable === 'function') instance.disable('x-powered-by')
    if (this.limits.maxBodyBytes !== undefined && this.limits.maxBodyBytes !== Infinity && ExpressParsers.active(instance)) {
      const message = 'maxBodyBytes is set but an Express body parser is active: bodies it parses into objects are bounded only by the parser\'s own limit'
      if (this.logger) this.logger.warn(message)
      else console.warn(message)
    }
    const answer = (req: Request, res: ExResponse, refusal?: AsterResponse): Promise<unknown> => {
      return this.dispatch(createExpressRequest(req, this.classes.get(AsterRequest), res), (response) => {
        if (this.closing) NodeServer.endConnection(res)
        return response.toServerResponse(res)
      }, refusal)
    }
    // `use`, not `all(path)`: Express does not decode the path, so `GET /%` reaches the app as on the other adapters.
    instance.use((req: Request, res: ExResponse) => answer(req, res))
    // Errors of the middlewares mounted before (body parsers...) that no error handler of the user took.
    instance.use((err: unknown, req: Request, res: ExResponse, next: NextFunction) => {
      if (res.headersSent) return next(err)
      return answer(req, res, AdapterErrors.fromFramework(err, this.logger, this.classes.get(AsterResponse)))
    })

    return new Promise<void>((resolve, reject) => {
      let settled = false
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        callback?.(err)
        reject(err)
      }
      // `args` is a valid prefix of `ExpressListenArgs` (without the callback); TS does not narrow the union.
      const listen = instance.listen.bind(instance) as (...input: unknown[]) => ReturnType<Express['listen']>
      // Express 5 also calls the callback with the `listen` error (port in use).
      const server = listen(...args, (err?: Error) => {
        if (err) return fail(err)
        if (settled) return
        settled = true
        this.handle = NodeServer.handle(this, server)
        callback?.()
        resolve()
      }).on('error', fail)
    })
  }
})
