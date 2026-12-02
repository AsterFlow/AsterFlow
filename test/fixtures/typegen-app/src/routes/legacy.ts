import type { AsterResponse } from '@asterflow/response'
import { Method } from '@asterflow/router'
import { legacyMw } from '../middlewares'

// Handler declared separately (named function), resolved by the identifier.
function legacyHandler({ response }: { response: AsterResponse }) {
  return response.success('pong' as const)
}

export default new Method().type(Method.GET).use(legacyMw).handler(legacyHandler)
