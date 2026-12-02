import { describe, expect, test } from 'bun:test'
import { Middleware, MiddlewareRunner, type AnyMiddleware } from '@asterflow/router'
import { AsterResponse } from '@asterflow/response'

const request = {} as never

function middleware(name: string, onRun: (args: any) => unknown): AnyMiddleware {
  return new Middleware({ name, onRun: onRun as never })
}

describe('MiddlewareRunner.run', () => {
  test('runs in order and shares the context and the body', async () => {
    const seen: unknown[] = []
    const result = await MiddlewareRunner.run({ middlewares: [
      middleware('a', ({ next, schema }) => { seen.push(schema); return next({ user: 1 }) }),
      middleware('b', async ({ next, context }) => { seen.push({ ...context }); return next({ role: 'x' }) })
    ] }, { request, response: new AsterResponse(), body: { id: 1 } })
    expect(result).toEqual({ context: { user: 1, role: 'x' } })
    expect(seen).toEqual([{ id: 1 }, { user: 1 }])
  })

  test.each([
    ['returned', ({ response }: { response: AsterResponse }) => response.unauthorized({ message: 'no' } as never)],
    ['thrown', ({ response }: { response: AsterResponse }) => { throw response.unauthorized({ message: 'no' } as never) }]
  ])('a %s response stops the chain', async (_name, refuse) => {
    let ran = false
    const response = new AsterResponse()
    const result = await MiddlewareRunner.run({ middlewares: [middleware('guard', refuse), middleware('next', () => { ran = true })] }, { request, response })
    expect(result.response).toBe(response)
    expect(ran).toBe(false)
  })

  test.each([
    [undefined, 'undefined'],
    [null, 'null'],
    [true, 'boolean'],
    [[], 'an array'],
    [{}, 'a plain object'],
    [{ status: 401, error: 'UNAUTHORIZED' }, 'a plain object'],
    [Object.create(null), 'a plain object'],
    [new Response('no', { status: 401 }), 'an instance of Response'],
    [new Error('no'), 'an instance of Error']
  ])('a middleware that returns %p does not let the request through', async (value, shown) => {
    const run = MiddlewareRunner.run({ middlewares: [middleware('guard', ({ response }) => { response.unauthorized({}); return value })] }, { request, response: new AsterResponse() })
    await expect(run).rejects.toThrow(`Middleware "guard" returned ${shown}: return \`next({ ... })\` to continue or a response`)
  })

  test('other errors propagate', async () => {
    const run = MiddlewareRunner.run({ middlewares: [middleware('broken', () => { throw new Error('boom') })] }, { request, response: new AsterResponse() })
    await expect(run).rejects.toThrow('boom')
  })
})
