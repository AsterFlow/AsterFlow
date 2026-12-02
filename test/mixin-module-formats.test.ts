import { beforeAll, describe, expect, test } from 'bun:test'
import { build, type BuildOptions } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tempDir } from './helpers/temp-dir'

const root = resolve(import.meta.dir, '..')
const dir = tempDir('asterflow-formats-')

/** Two independent copies of the framework: the state of an ESM app that loads a CommonJS plugin. */
beforeAll(async () => {
  writeFileSync(join(dir, 'entry.ts'), ['plugin', 'router', 'request', 'response'].map((name) => `export * from '${root}/packages/${name}/src/index'`).join('\n'))
  const options: BuildOptions = { entryPoints: [join(dir, 'entry.ts')], bundle: true, platform: 'node', target: 'node20', logLevel: 'error', external: ['kfg', 'zod'] }
  await build({ ...options, format: 'esm', outfile: join(dir, 'esm.mjs') })
  await build({ ...options, format: 'cjs', outfile: join(dir, 'cjs.cjs'), logOverride: { 'empty-import-meta': 'silent' } })
  writeFileSync(join(dir, 'app.mjs'), `
import { createRequire } from 'node:module'
import * as esm from './esm.mjs'
const cjs = createRequire(import.meta.url)('./cjs.cjs')
const registry = new esm.ClassRegistry()
const once = cjs.Mixin.into(cjs.AsterResponse, { once: true, name: 'hello' }).add({ hello() { return 'hello' } })
registry.register(once, 'greeter')
registry.register(esm.Mixin.into(esm.AsterResponse, { once: true, name: 'hello' }).add({ hello() { return 'again' } }), 'greeter')
registry.register(cjs.Mixin.into(cjs.AsterRequest).add({ who() { return 'request' } }), 'greeter')
registry.lock()
const route = new cjs.Method({ path: '/x' }).handler(() => {})
const group = new cjs.Router({ path: '/g' })
console.log(JSON.stringify({
  copies: esm.AsterResponse !== cjs.AsterResponse,
  response: new (registry.get(esm.AsterResponse))().hello(),
  request: registry.get(esm.AsterRequest).prototype.who(),
  route: [route instanceof esm.MethodClass, esm.RouteInspector.isMethod(route), esm.RouteInspector.inspect(route).path],
  group: group instanceof esm.Router
}))`)
})

describe('objects of the CommonJS build in an ESM app', () => {
  test.each(['node', 'bun'])('mixins, routes and routers are recognized on %s', (runtime) => {
    const { stdout, stderr } = spawnSync(runtime, [join(dir, 'app.mjs')], { encoding: 'utf8' })
    expect(stderr).toBe('')
    expect(JSON.parse(stdout)).toEqual({ copies: true, response: 'hello', request: 'request', route: [true, true, '/x'], group: true })
  })
})
