/**
 * Request hot paths (H1/H2/H3/H7): lazy `url`, empty-body short-circuit, target slice,
 * header materialization (Bun `Headers` and Node `HeaderMap.flatten`) and `getMethod`.
 */
import { bench, group } from 'mitata'
import type { IncomingMessage } from 'node:http'
import { HeaderMap } from '../../packages/request/src/utils/HeaderMap.ts'
import { ECHO_BODY } from '../shared/app.ts'
import { request as createBunRequest } from '../../core/src/runtime/bun.ts'
import { request as createNodeRequest } from '../../core/src/runtime/node.ts'

const URL_WITH_QUERY = 'http://bench/users/42?page=2&sort=name'
const HEADERS = { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'bench', authorization: 'Bearer x', cookie: 'a=1; b=2', host: 'bench', 'accept-encoding': 'gzip, br', connection: 'keep-alive' }
const NODE_HEADERS = { ...HEADERS, 'x-list': ['a', 'b'] } as unknown as IncomingMessage['headers']
const nodeRequest = { url: '/users/42?page=2', method: 'GET', headers: NODE_HEADERS } as unknown as IncomingMessage

group('request-hot', () => {
  bench('bun wrap only', () => createBunRequest(new Request(URL_WITH_QUERY)))
  bench('bun wrap + getPath + getSearch + getMethod', () => {
    const r = createBunRequest(new Request(URL_WITH_QUERY))
    return r.getPath() + r.getSearch() + r.getMethod()
  })
  bench('bun wrap + getHeaders (8)', () => createBunRequest(new Request(URL_WITH_QUERY, { headers: HEADERS })).getHeaders())
  bench('bun wrap + getBody GET', async () => createBunRequest(new Request(URL_WITH_QUERY)).getBody())
  bench('bun wrap + getBody json', async () => createBunRequest(new Request('http://bench/echo', { method: 'POST', body: ECHO_BODY, headers: HEADERS })).getBody())
  bench('node HeaderMap.flatten (9)', () => HeaderMap.flatten(NODE_HEADERS))
  bench('node wrap + getHeaders + getMethod', () => {
    const r = createNodeRequest(nodeRequest)
    return r.getHeaders() && r.getMethod()
  })
})
