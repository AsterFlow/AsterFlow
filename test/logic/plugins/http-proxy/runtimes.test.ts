import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { NodeProbe } from '../../../helpers/node-probe'
import { tempDir } from '../../../helpers/temp-dir'

interface ProbeResult {
  smuggling: Record<string, { seen: Array<{ method: string, url: string, body: string }>, victim: string }>
  bodiless: { transferEncoding: string | null, body: string }
  stale: { get: number[], post: number[], postsReceived: number, fresh: number, freshReceived: number }
  lengths: { head: string | null, headEncoded: string | null, notModified: number }
  tls: { name: string, host: string, ip: string }
}

const SMUGGLED = 'GET /internal/admin HTTP/1.1\r\nHost: internal\r\nX-Ignore: '
const runtimes = [['bun', process.execPath], ['node', NodeProbe.node]] as const

let bundle: string
const env: Record<string, string> = {}

beforeAll(() => {
  const dir = tempDir('asterflow-proxy-tls-')
  const key = join(dir, 'key.pem')
  const cert = join(dir, 'cert.pem')
  const openssl = Bun.spawnSync(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert])
  if (openssl.exitCode !== 0) throw new Error(`openssl failed: ${openssl.stderr.toString()}`)
  Object.assign(env, { PROBE_KEY: key, PROBE_CERT: cert, NODE_EXTRA_CA_CERTS: cert })
  bundle = NodeProbe.bundle('test/fixtures/node-probes/http-proxy.ts')
}, 30_000)

describe.each(runtimes)('http-proxy over the %s HTTP client', (name, executable) => {
  const skip = name === 'node' && NodeProbe.skip
  let result: ProbeResult
  beforeAll(async () => {
    if (!skip) result = await NodeProbe.run<ProbeResult>(executable!, bundle, env)
  }, 30_000)

  test.skipIf(skip)('a chunked body never becomes a second request, whatever the method', () => {
    for (const method of ['DELETE', 'OPTIONS', 'PROPFIND', 'POST']) {
      expect(result.smuggling[method]).toEqual({
        seen: [{ method, url: '/public/x', body: SMUGGLED }, { method: 'GET', url: '/public/me', body: '' }],
        victim: 'page /public/me'
      })
    }
  })

  test.skipIf(skip)('a DELETE without a body is not framed as chunked', () => {
    expect(result.bodiless).toEqual({ transferEncoding: null, body: '' })
  })

  test.skipIf(skip)('a connection closed by the upstream is retried once for GET and never for POST', () => {
    expect(result.stale.get).toEqual([200, 200])
    expect(result.stale.postsReceived).toBe(2)
    // undici retries an idempotent request without a body once on a reset, on a fresh connection too (RFC 9110 §9.2.2).
    if (name === 'node') expect([result.stale.fresh, result.stale.freshReceived]).toEqual([502, 2])
    // Bun notices the closed connection before or after it writes: both are correct, a third request is not.
    if (name === 'node') expect(result.stale.post).toEqual([200, 502])
  })

  test.skipIf(skip)('HEAD keeps the Content-Length of the upstream', () => {
    expect(result.lengths.head).toBe('5')
    expect(result.lengths.notModified).toBe(304)
  })

  test.skipIf(skip)('TLS uses the target name while the client Host is forwarded', () => {
    expect(result.tls).toEqual({ name: 'localhost', host: 'myapp.example', ip: 'myapp.example' })
  })
})
