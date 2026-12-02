import { Method } from '@asterflow/router'
import type { Pet } from '../../types'

declare const pets: Pet[]

// User example: no `.openapi()`.
export default new Method().type(Method.GET).handler(({ response }) => {
  if (pets.length === 0) return response.notFound({ error: 'NO_PETS' as const })
  return response.success(pets)
})
