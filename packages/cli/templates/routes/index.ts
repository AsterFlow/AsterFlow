import { Method } from '@asterflow/router'

export default Method.type(Method.GET).handler(({ response }) => response.success({ message: 'Hello from AsterFlow!', data: {} }))
