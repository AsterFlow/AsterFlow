import { Method } from '@asterflow/router'
import { authMw } from '../middlewares'

export default new Method().type(Method.GET).use(authMw).handler(({ response, user }) => response.success({ id: user.id, raw: JSON.parse('1') as any }))
