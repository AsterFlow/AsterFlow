import { Method, Router } from '@asterflow/router'
import type { AsterResponse } from '@asterflow/response'
import type { Tree } from './types'

declare const tree: Tree | null
declare const dynamic: string

// Controller mode: no fs, declared path.
export const health = new Method({ path: '/health' }).handler(({ response }) => response.success(tree))

const api = new Router({ path: '/api' })
export const echo = api.path('/echo').type(['get', 'post']).handler(({ response }) => response.json({ ok: true }))

// Dynamic path: warning and skipped route.
export const skipped = new Method({ path: dynamic }).handler(({ response }) => response.success(1))

// Handler coming from an object: no function node, uses the signature.
const handlers = { ping: ({ response }: { response: AsterResponse }) => response.success({ pong: true }) }
export const ping = new Method({ path: '/ping' }).handler(handlers.ping)

// Return that is not an AsterResponse: warning.
// @ts-expect-error -- on purpose, the handler must return a response
export const broken = new Method({ path: '/broken' }).handler(() => 'oops')
