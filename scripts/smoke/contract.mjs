/**
 * HTTP contract of the published packages, run by scripts/smoke-packages.ts in an
 * empty project with nothing but `npm install`. Runs on Node and on Bun; the app
 * picks the runtime by itself.
 *
 * Usage: `node contract.mjs '["asterflow","@asterflow/cors",...]'`
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

for (const name of JSON.parse(process.argv[2])) {
  const esm = await import(name)
  const cjs = require(name)
  assert.deepEqual(Object.keys(cjs).filter((key) => key !== '__esModule').sort(), Object.keys(esm).filter((key) => key !== 'module.exports').sort(), `${name}: CJS and ESM export different names`)
}

const { AsterFlow } = await import('asterflow')
const { helmetPlugin } = await import('@asterflow/helmet')
const { z } = await import('zod')
// An ESM app with routes and plugins of the CommonJS builds, as a CommonJS dependency would provide them.
const { Method, Router } = require('@asterflow/router')
const { cookiePlugin } = require('@asterflow/cookie')

/** Builds the app. */
function createApp() {
  const router = new Router({ path: '/multi' })
  router.path('/:name').type('get').handler(({ response, url }) => response.success({ name: url.getParams().name }))
  return new AsterFlow()
    .use(helmetPlugin)
    .use(cookiePlugin, {})
    .controller(new Method({ path: '/users/:id.number' }).type(Method.GET).handler(({ response, url }) => response.success({ id: url.getParams().id })))
    .controller(new Method({ path: '/echo' }).type(Method.POST).schema(z.object({ name: z.string().min(1) })).handler(({ response, schema }) => response.created(schema)))
    .controller(new Method({ path: '/cookie' }).type(Method.GET).handler(({ response }) => response.cookie('seen', '1').noContent()))
    .controller(new Method({ path: '/boom' }).type(Method.GET).handler(() => { throw new Error('secret detail') }))
    .controller(router)
}

/** Listens on a free port. Returns the origin and how to stop. */
async function start() {
  const app = createApp()
  const host = '127.0.0.1'
  await app.listen({ port: 0, hostname: host })
  const port = app.runtime === 'bun' ? app.server.port : app.server.address().port
  return { origin: `http://${host}:${port}`, runtime: app.runtime, close: () => app.close({ force: true }) }
}

const post = (origin, body) => fetch(`${origin}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })

{
  const { origin, runtime, close } = await start()
  try {
    const user = await fetch(`${origin}/users/42`)
    assert.deepEqual([user.status, await user.json()], [200, { id: 42 }])
    assert.equal(user.headers.get('x-content-type-options'), 'nosniff')

    const created = await post(origin, '{"name":"a"}')
    assert.deepEqual([created.status, await created.json()], [201, { name: 'a' }])
    assert.equal((await post(origin, '{"name":""}')).status, 422)
    assert.equal((await post(origin, '{"name":')).status, 400)
    assert.equal((await post(origin, JSON.stringify({ name: 'a'.repeat(2 * 1024 * 1024) }))).status, 413)

    assert.match((await fetch(`${origin}/cookie`)).headers.getSetCookie()[0], /^seen=1/)
    assert.deepEqual(await (await fetch(`${origin}/multi/a`)).json(), { name: 'a' })
    assert.equal((await fetch(`${origin}/nowhere`)).status, 404)
    const boom = await fetch(`${origin}/boom`)
    assert.equal(boom.status, 500)
    assert.ok(!(await boom.text()).includes('secret detail'))
  } finally {
    await close()
  }
  assert.equal(runtime, process.versions.bun ? 'bun' : 'node')
  console.log(`contract ok: ${process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.versions.node}`}, ${runtime} runtime`)
}
