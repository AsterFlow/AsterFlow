/**
 * Response building and serialization to the native types of each runtime.
 */
import { bench, group } from 'mitata'
import { AsterResponse } from '../../packages/response/src/index.ts'

const payload = { data: Array.from({ length: 50 }, (_, id) => ({ id, title: `Item ${id}`, tags: ['a', 'b', 'c'] })) }

group('response', () => {
  bench('success({ pong }) -> Response', () => new AsterResponse().success({ pong: true }).toResponse())
  bench('success(50 items) -> Response', () => new AsterResponse().success(payload).toResponse())
})
