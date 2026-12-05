/**
 * Request wrapper cost on the Bun base: URL accessors, header map and JSON body.
 */
import { bench, group } from 'mitata'
import { ECHO_BODY } from '../shared/app.ts'
import { request as createBunRequest } from '../../core/src/runtime/bun.ts'

const URL_WITH_QUERY = 'http://bench/users/42?page=2&sort=name&tags=a&tags=b'
const HEADERS = { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'bench', authorization: 'Bearer x', cookie: 'a=1; b=2' }

group('request', () => {
  bench('wrap + getTarget', () => createBunRequest(new Request(URL_WITH_QUERY)).getTarget())
  bench('wrap + getQuery(page)', () => createBunRequest(new Request(URL_WITH_QUERY)).getQuery('page'))
  bench('wrap + getHeaders (5)', () => createBunRequest(new Request(URL_WITH_QUERY, { headers: HEADERS })).getHeaders())
  bench('wrap + getBody json', () => createBunRequest(new Request('http://bench/echo', { method: 'POST', body: ECHO_BODY, headers: HEADERS })).getBody())
})
