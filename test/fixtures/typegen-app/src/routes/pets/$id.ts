import { Method } from '@asterflow/router'
import type { ExternalNode } from '../../../../typegen-external/node'
import type { LegacyOwner } from '../../legacy'
import type { Money, Page, Owner, Pet } from '../../types'

declare function find(id: string): Promise<Pet | undefined>
declare const owners: Page<Owner>
declare const pets: Page<Pet>
declare const price: Money
declare const currentId: string
declare const legacy: LegacyOwner
declare const ext: ExternalNode

export default new Method().type(Method.GET).handler(async ({ response }) => {
  const pet = await find(currentId)
  if (!pet) return response.notFound({ error: 'NOT_FOUND' as const })
  return response.success({ ...pet, price, owners, related: pets, legacy, ext })
})
