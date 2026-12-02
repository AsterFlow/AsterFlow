/**
 * Full in-process pipeline without a socket: request wrapper, `Adapter.dispatch`
 * (hooks, handler, onSend, onFinal) and serialization to a Web `Response`.
 */
import { bench, group } from 'mitata'
import { adapters } from '../../packages/adapter/src/index.ts'
import { createBunRequest, Request as AsterRequest } from '../../packages/request/src/index.ts'
import { ECHO_BODY, createBenchApp } from '../shared/app.ts'
import { expectStatus } from '../shared/expect-status.ts'

const app = createBenchApp(adapters.bun)
const driver = app.driver

/**
 * Dispatches one Web request through the app and serializes the response.
 *
 * @param input - Web request.
 * @returns The Web response.
 */
const dispatch = (input: Request) => driver.dispatch(createBunRequest(input, driver.classes.get(AsterRequest)), (response) => response.toResponse())

/** Benchmarked requests: name, request factory and the status that proves the intended path runs. */
const CASES: ReadonlyArray<readonly [name: string, create: () => Request, status: number]> = [
  ['GET /ping', () => new Request('http://bench/ping'), 200],
  ['GET /users/42', () => new Request('http://bench/users/42'), 200],
  ['POST /echo (zod)', () => new Request('http://bench/echo', { method: 'POST', body: ECHO_BODY, headers: { 'content-type': 'application/json' } }), 200],
  ['GET 404', () => new Request('http://bench/nope'), 404]
]

for (const [name, create, status] of CASES) await expectStatus(name, () => dispatch(create()), status)

group('pipeline', () => {
  for (const [name, create] of CASES) bench(name, () => dispatch(create()))
})
