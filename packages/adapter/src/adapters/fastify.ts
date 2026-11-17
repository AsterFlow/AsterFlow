import { createFastifyRequest, IncomingBody, Request } from '@asterflow/request'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { Adapter } from '../controllers/Adapter'
import { Runtime } from '../types/adapter'
import { AdapterErrors } from '../utils/errorHandler'
import { NodeServer } from '../utils/NodeServer'

export default new Adapter({
  runtime: Runtime.Fastify,
  async listen(instance: FastifyInstance, params, callback) {
    const conflict = this.alreadyListening()
    if (conflict) {
      callback?.(conflict, '')
      return
    }
    const handler = async (request: FastifyRequest, reply?: FastifyReply) => {
      // Um corpo descartado (413) só fecha o socket depois que a resposta sai.
      if (request.raw && reply?.raw) IncomingBody.link(request.raw, reply.raw)
      return await this.dispatch(createFastifyRequest(request, this.classes.get(Request), reply?.raw), (response) => response.toResponse({ method: request.method, onStreamError: (err) => this.reportStreamError(err) })) ?? AdapterErrors.bare()
    }
    // `maxBodyBytes` vira o `bodyLimit` da rota: o parser do Fastify recusa (413) antes de bufferizar.
    if (this.maxBodyBytes === undefined) instance.all('*', handler)
    else instance.all('*', { bodyLimit: this.maxBodyBytes }, handler)

    try {
      const address = await instance.listen(params)
      // `instance.server` é o `http.Server` do Fastify (ausente só em mocks estruturais).
      if (instance.server) this.handle = NodeServer.handle(this, instance.server, () => instance.close())
      callback?.(null, address)
    } catch (err) {
      callback?.(AdapterErrors.toError(err), '')
    }
  }
})
