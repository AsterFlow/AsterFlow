import type { OutgoingHttpHeaders } from 'http'

/** Removes the index signatures (`string`/`number`) of an object type. */
type OmitIndexSignature<T> = {
  [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K];
}

/** HTTP header names (known or free); use only for input values, not output ones. */
export type HttpHeader = keyof OmitIndexSignature<OutgoingHttpHeaders> | (string & Record<never, never>)

/** Forces TypeScript to evaluate and "flatten" the structure of an object type. */
export type Prettify<T> = {
  [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K]
} & {};