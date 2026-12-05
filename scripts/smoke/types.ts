/** Typechecked by scripts/smoke-packages.ts against the published declarations, with no other setup. */
import { corsPlugin } from '@asterflow/cors'
import { cookiePlugin } from '@asterflow/cookie'
import { Method } from '@asterflow/router'
import { AsterFlow } from 'asterflow'
import { z } from 'zod'

export const app = new AsterFlow()
  .use(corsPlugin, { origin: ['https://a.test'] })
  .use(cookiePlugin, {})
  .controller(new Method({ path: '/users/:id.number' }).type(Method.GET).handler(({ response, url }) => {
    const id: number = url.getParams().id
    // @ts-expect-error the parameter is a number, so an `any` here would be a broken declaration
    const text: string = url.getParams().id
    return response.cookie('seen', '1').success({ id, text })
  }))
  .controller(new Method({ path: '/echo' }).type(Method.POST).schema(z.object({ name: z.string() })).handler(({ response, schema }) => {
    const name: string = schema.name
    return response.created({ name })
  }))

// typebox is not installed here: a plain object must still be refused, not widened to `any`.
// @ts-expect-error a plain object is not a schema
new Method().schema({ name: 'x' })
