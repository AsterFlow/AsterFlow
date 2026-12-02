import { z } from 'zod'

/** Branded id: in JSON it is just `string`. */
export type PetId = string & { readonly __brand: 'PetId' }

export enum Size { Small, Medium, Large }
export enum Mood { Happy = 'happy', Grumpy = 'grumpy' }
export enum Single { Only = 7 }

export interface Owner {
  name: string
  email?: string
}

export interface Pet {
  id: PetId
  name: string
  kind: 'dog' | 'cat'
  size: Size
  mood: Mood
  single: Single
  tag?: string
  nickname: string | null
  birth: Date
  owner?: Owner
  tags: readonly string[]
  position: [x: number, y: number]
  meta: Record<string, number>
  scores: [string, ...number[]]
  mixed: 1 | 'a'
  flag: true | 'x'
  onClick: () => void
  secret: symbol
  gone?: undefined
  impossible: never
  labels: Page<string>
  code: 'none' | number
  [Symbol.iterator]?: () => void
  bark(): void
}

export interface Page<T> {
  items: T[]
  total: number
}

/** Recursive tree: `$ref` to itself. */
export interface Tree {
  value: number
  children: Tree[]
}

export class Money {
  constructor(readonly cents: number) {}
  toJSON(): { amount: string, currency: 'BRL' } {
    return { amount: (this.cents / 100).toFixed(2), currency: 'BRL' }
  }
}

export const PetInput = z.object({ name: z.string(), age: z.number().optional() })
export type PetInput = z.infer<typeof PetInput>
