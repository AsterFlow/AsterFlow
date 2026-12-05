/**
 * Isolated cost of `JWT.verify()` (HS256 and ES256).
 * Run: `bun micro/jwt.bench.ts` (from `benchmark/`).
 */
import { bench, group, run } from 'mitata'
import { JWT } from '../../plugins/jwt/src/index.ts'

const SECRET = 'bench-secret-with-at-least-32-bytes-long'
const hs = new JWT({ secret: SECRET })
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const es = new JWT({ privateKey: pair.privateKey, publicKey: pair.publicKey, algorithm: 'ES256' })

const hsToken = await hs.sign({ sub: 'user-1', scope: 'read write' }, { expiresIn: '1h' })
const esToken = await es.sign({ sub: 'user-1' }, { expiresIn: '1h' })

group('jwt verify', () => {
  bench('HS256 verify', () => hs.verify(hsToken))
  bench('ES256 verify', () => es.verify(esToken))
  bench('HS256 sign', () => hs.sign({ sub: 'user-1' }, { expiresIn: '1h' }))
})

await run()
