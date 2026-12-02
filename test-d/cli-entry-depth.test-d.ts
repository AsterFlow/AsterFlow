import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import { corsPlugin } from '@asterflow/cors'
import { helmetPlugin } from '@asterflow/helmet'
import { rateLimitPlugin } from '@asterflow/rate-limit'
import { compressionPlugin } from '@asterflow/compression'
import { websocketPlugin } from '@asterflow/websocket'
import { multipartPlugin } from '@asterflow/multipart'
import { staticPlugin } from '@asterflow/static'
import { httpProxyPlugin } from '@asterflow/http-proxy'
import { cookiePlugin } from '@asterflow/cookie'
import { Method } from '@asterflow/router'
import { describe, expect, test } from 'tstyche'

// Guards the shape of the EntryGenerator entry (packages/cli/src/generators/appEntry.ts),
// which emits a single `.use()...controller()...listen()` chain. The core flattens the Def
// (WithRoutes/WithExtension in core/src/controllers/Asterflow.ts), so the long chain
// compiles without TS2589; if that regresses, this test fails.
const route = (path: string) => new Method({ path }).handler(({ response }) => response.success({ path }))
const r0 = route('/r0')
const r1 = route('/r1')
const r2 = route('/r2')
const r3 = route('/r3')
const r4 = route('/r4')
const r5 = route('/r5')

describe('CLI generated entry depth', () => {
  test('a long .use()/.controller() chain compiles without TS2589', () => {
    const app = new AsterFlow({ driver: adapters.bun })
      .use(corsPlugin, { origin: ['http://localhost'] })
      .use(helmetPlugin)
      .use(rateLimitPlugin, { limit: 100, window: 60_000 })
      .use(compressionPlugin, { threshold: 1024 })
      .use(websocketPlugin)
      .use(multipartPlugin)
      .use(staticPlugin, { root: './public', prefix: '/static' })
      .use(httpProxyPlugin, { routes: { '/upstream': 'http://127.0.0.1:4000' } })
      .use(cookiePlugin, { secrets: ['x'] })
      .controller(r0)
      .controller(r1)
      .controller(r2)
      .controller(r3)
      .controller(r4)
      .controller(r5)
    void app
    expect(app.reminist).type.not.toBe<any>()
    expect(route).type.toBeCallableWith('/x')
  })
})
