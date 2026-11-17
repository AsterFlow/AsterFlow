import type { TshViewer, AbstractShape } from '@caeljs/tsh'
import type { TypeOf, ZodTypeAny } from 'zod'

export type AnySchema = AbstractShape<any> | ZodTypeAny

export type InferSchema<S> = S extends AbstractShape<any>
  ? TshViewer<ReturnType<S['parse']>>
  : S extends ZodTypeAny
    ? TypeOf<S>
    : never
