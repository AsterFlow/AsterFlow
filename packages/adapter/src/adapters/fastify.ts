import { createFastifyRequest, Request } from '@asterflow/request'
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { Adapter } from '../controllers/Adapter'
import { Runtime } from '../types/adapter'
import { AdapterErrors } from '../utils/errorHandler'
import { NodeServer } from '../utils/NodeServer'

export default new Adapter({
  runtime: Runtime.Fastify,
  async listen(instance: FastifyInstance, params, callback) {
    const answer = async (request: FastifyRequest, reply: FastifyReply): Promise<Response> => {
      const aster = createFastifyRequest(request, this.classes.get(Request), reply.raw)
      return await this.dispatch(aster, (response) => {
        if (this.closing) NodeServer.endConnection(reply.raw)
        return response.toResponse({ method: request.method, onStreamError: (err) => this.reportStreamError(err) }, aster)
      }) ?? AdapterErrors.bare()
    }

    let address: string
    try {
      const conflict = this.alreadyListening()
      if (conflict) throw conflict
      if (typeof instance?.register !== 'function' || (params !== undefined && typeof params !== 'object')) {
        throw new TypeError('adapters.fastify needs your instance and the listen options: app.listen(fastify(), { port: 3000 })')
      }
      // Encapsulated scope: the parsers and the error handler below do not affect the user's own Fastify routes.
      await instance.register(async (scope) => {
        // The payload is left untouched: AsterFlow reads and parses it as on the other adapters.
        scope.removeAllContentTypeParsers()
        scope.addContentTypeParser('*', (_request, _payload, done) => done(null))
        scope.setErrorHandler<FastifyError>((err, request, reply) => {
          // A `Content-Type` Fastify cannot parse: AsterFlow reads the body, so it decides, as on the other
          // adapters. Errors of the user's own hooks go to their handler.
          if (!err.code?.startsWith('FST_ERR_CTP_')) throw err
          return answer(request, reply)
        })
        scope.all('*', (request, reply) => answer(request, reply))
      })
      address = await instance.listen(params)
      this.handle = NodeServer.handle(this, instance.server, () => instance.close())
    } catch (err) {
      const error = AdapterErrors.toError(err)
      callback?.(error, '')
      throw error
    }
    callback?.(null, address)
  }
})
