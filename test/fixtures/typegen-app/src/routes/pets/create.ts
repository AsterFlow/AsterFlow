import { Method } from '@asterflow/router'
import { PetInput } from '../../types'

export default new Method().type(Method.POST).schema(PetInput).handler(({ response, schema }) => {
  if (!schema.name) return response.status(400).send({ issues: ['name'] })
  const created: PetInput & { id: number } = { ...schema, id: 1 }
  return response.created(created)
})
