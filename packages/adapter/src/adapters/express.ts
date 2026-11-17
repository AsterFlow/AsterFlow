import { createExpressRequest, IncomingBody, Request as AsterRequest } from '@asterflow/request'
import { type Express, type Response as ExResponse, type Request } from 'express'
import { Adapter } from '../controllers/Adapter'
import { Runtime } from '../types/adapter'
import { NodeServer } from '../utils/NodeServer'

/** Detecta body parsers (`express.json()`, `urlencoded`, `text`, `raw`) já montados no app. */
class ExpressParsers {
  static readonly names = new Set(['jsonParser', 'urlencodedParser', 'textParser', 'rawParser'])

  static active(instance: Express): boolean {
    const router = (instance as { router?: { stack?: Array<{ name?: string }> } }).router
    return (router?.stack ?? []).some((layer) => layer.name !== undefined && ExpressParsers.names.has(layer.name))
  }
}

type ListenCallback = (err?: Error) => void

export default new Adapter({
  runtime: Runtime.Express,
  listen(instance: Express, ...params) {
    // O `net` usa só a última função como callback: a do usuário é tirada
    // dos argumentos e chamada aqui (com o erro, se o `listen` falhar).
    const last: unknown = params.at(-1)
    const callback = typeof last === 'function' ? last as ListenCallback : undefined
    const args = (callback ? params.slice(0, -1) : params) as unknown[]

    const conflict = this.alreadyListening()
    if (conflict) {
      callback?.(conflict)
      return Promise.reject(conflict)
    }

    // AsterFlow responde por esse app: sem o `X-Powered-By: Express` (vazamento de stack).
    if (typeof instance.disable === 'function') instance.disable('x-powered-by')
    if (this.maxBodyBytes !== undefined && ExpressParsers.active(instance)) {
      const message = 'maxBodyBytes is set but an Express body parser is active: bodies it parses into objects are bounded only by the parser\'s own limit'
      if (this.logger) this.logger.warn(message)
      else console.warn(message)
    }
    instance.all('/{*path}', (req: Request, res: ExResponse) => {
      // Um corpo descartado (413) só fecha o socket depois que a resposta sai.
      IncomingBody.link(req, res)
      return this.dispatch(createExpressRequest(req, this.classes.get(AsterRequest), res), (response) => response.toServerResponse(res))
    })

    return new Promise<void>((resolve, reject) => {
      let settled = false
      const fail = (err: Error) => {
        if (settled) return
        settled = true
        callback?.(err)
        reject(err)
      }
      // `args` é um prefixo válido de `ExpressListenArgs` (sem o callback); o TS não estreita a união.
      const listen = instance.listen.bind(instance) as (...input: unknown[]) => ReturnType<Express['listen']>
      // O Express 5 também chama o callback com o erro do `listen` (porta em uso).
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
