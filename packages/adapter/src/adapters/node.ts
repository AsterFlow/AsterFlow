import { createNodeRequest, Request } from '@asterflow/request'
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
        return this.dispatch(createNodeRequest(request, this.classes.get(Request), output), (response) => {
          if (this.closing) NodeServer.endConnection(output)
          return response.toServerResponse(output)
        })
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
