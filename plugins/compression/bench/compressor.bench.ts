/**
 * Micro benchmark of `Compressor.apply` on a dynamic JSON body (the `compress` HTTP scenario)
 * and of the `Accept-Encoding` negotiation alone.
 *
 * Usage: `bun run plugins/compression/bench/compressor.bench.ts`
 */
import { bench, run, summary } from 'mitata'
import { AsterFlow } from '../../../core/src/index'
import { Adapter, Runtime } from '../../../packages/adapter/src/index'
import { Request } from '../../../packages/request/src/index'
import { AcceptEncoding, AsterResponse } from '../../../packages/response/src/index'
import { Compressor } from '../src/index'

const driver = new Adapter({ runtime: Runtime.Bun, listen: () => {} })
const app = new AsterFlow({ driver })
const JSON_BODY = JSON.stringify({ items: Array.from({ length: 120 }, (_, i) => ({ id: i, name: `item-${i}`, ok: i % 2 === 0 })) })
const TINY = JSON.stringify({ ok: true })
const HEADER = 'gzip, deflate, br, zstd'
const compressor = new Compressor()
const AVAILABLE = ['br', 'gzip', 'deflate'] as const

/** Builds a request carrying a browser-like `Accept-Encoding`. */
function request(): Request<Runtime.Bun> {
  const RequestClass = app.classes.get(Request)
  return new RequestClass<Runtime.Bun>(new globalThis.Request('http://localhost/'), {
    getBody: async () => undefined,
    getHeaders: () => ({ 'accept-encoding': HEADER }),
    getMethod: () => 'GET',
    getPathname: () => '/'
  })
}

/** Runs `apply` on a fresh JSON response. */
async function apply(body: string): Promise<void> {
  const response = new AsterResponse().setHeader('Content-Type', 'application/json').send(body)
  await compressor.apply(request(), response)
}

summary(() => {
  bench(`apply ${JSON_BODY.length}B json (br)`, () => apply(JSON_BODY))
  bench('apply tiny json (below threshold)', () => apply(TINY))
  bench('negotiate', () => AcceptEncoding.negotiate(HEADER, AVAILABLE))
})

await run()
