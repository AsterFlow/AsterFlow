import { createNodeRequest, IncomingBody, Request } from '@asterflow/request'
import { createServer } from 'http'
import { Adapter } from '../controllers/Adapter'
import { Runtime } from '../types/adapter'
import { NodeServer } from '../utils/NodeServer'

export default new Adapter({
  runtime: Runtime.Node,
  listen(params, callback) {
    return new Promise<void>((resolve, reject) => {
      const conflict = this.alreadyListening()
      if (conflict) {
        callback?.(conflict)
        reject(conflict)
        return
      }

      const server = createServer(NodeServer.serverOptions(this), (request, output) => {
        // Um corpo descartado (413) só fecha o socket depois que a resposta sai.
        IncomingBody.link(request, output)
        return this.dispatch(createNodeRequest(request, this.classes.get(Request), output), (response) => response.toServerResponse(output))
      })

      server.on('error', (err) => {
        callback?.(err)
        reject(err)
      })

      server.listen(params, () => {
        this.handle = NodeServer.handle(this, server)
        callback?.(null)
        resolve()
      })
    })
  }
})
