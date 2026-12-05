import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync } from 'fs'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { runGenerate } from '../../../packages/cli/src/commands/generate'
import { RoutePaths } from '../../../packages/cli/src/typegen/RoutePaths'
import { RouteTypeExtractor } from '../../../packages/cli/src/typegen/RouteTypeExtractor'
import { RouteTypeManifestFile } from '../../../packages/cli/src/typegen/RouteTypeManifestFile'
import type { RouteTypeEntry, RouteTypeExtractorResult } from '../../../packages/cli/src/types/typegen'

// Fixture with ZERO `.openapi()` calls: every response comes from the handler type.
const APP = resolve(import.meta.dir, '../../fixtures/typegen-app')

let result: RouteTypeExtractorResult<unknown>
const route = (method: string, path: string): RouteTypeEntry => {
  const found = result.manifest.routes.find((entry) => entry.method === method && entry.path === path)
  if (!found) throw new Error(`route ${method} ${path} not found`)
  return found
}

beforeAll(() => {
  result = new RouteTypeExtractor({ tsconfig: join(APP, 'tsconfig.json') }).run()
})

describe('RouteTypeExtractor', () => {
  test('user example: GET /pets 200 = array of Pet, 404 from notFound', () => {
    expect(route('get', '/pets').responses).toEqual({
      200: { type: 'array', items: { $ref: '#/$defs/Pet' } },
      404: { type: 'object', properties: { error: { type: 'string', const: 'NO_PETS' } }, required: ['error'] }
    })
  })

  test('named types: Pet via $ref, optional fields out of required, converter gaps', () => {
    const pet = result.manifest.$defs.Pet!
    expect(pet.required).not.toContain('tag')
    expect(pet.required).not.toContain('owner')
    expect(pet.properties).toMatchObject({
      id: { type: 'string' },
      kind: { type: 'string', enum: ['dog', 'cat'] },
      size: { $ref: '#/$defs/Size' },
      mood: { $ref: '#/$defs/Mood' },
      single: { type: 'number', const: 7 },
      nickname: { anyOf: [{ type: 'null' }, { type: 'string' }] },
      birth: { type: 'string', format: 'date-time' },
      owner: { $ref: '#/$defs/src_types_Owner' },
      tags: { type: 'array', items: { type: 'string' } },
      position: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], items: false, minItems: 2 },
      scores: { type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'number' }, minItems: 1 },
      meta: { type: 'object', properties: {}, additionalProperties: { type: 'number' } },
      mixed: { enum: [1, 'a'] },
      flag: { enum: ['x', true] },
      code: { anyOf: [{ type: 'string', const: 'none' }, { type: 'number' }] },
      impossible: { not: {} },
      labels: { $ref: '#/$defs/Page_string' }
    })
    // Methods, functions and symbol keys are left out of the schema.
    expect(Object.keys(pet.properties!)).not.toContain('bark')
    expect(Object.keys(pet.properties!)).not.toContain('onClick')
    expect(Object.keys(pet.properties!)).not.toContain('secret')
    expect(Object.keys(pet.properties!)).not.toContain('gone')
    expect(result.manifest.$defs.Size).toEqual({ type: 'integer', enum: [0, 1, 2] })
    expect(result.manifest.$defs.Mood).toEqual({ type: 'string', enum: ['happy', 'grumpy'] })
    expect(result.manifest.$defs.PetId).toBeUndefined()
  })

  test('generic instances get unique $defs names; same-name types get a counter', () => {
    const body = route('get', '/pets/:id').responses[200]!
    expect(body.properties).toMatchObject({
      owners: { $ref: '#/$defs/Page_Owner' },
      related: { $ref: '#/$defs/Page_Pet' },
      legacy: { $ref: '#/$defs/Owner' },
      price: { $ref: '#/$defs/Money' },
      // Outside the root: expanded, recursion cut with `{}`.
      ext: { type: 'object', properties: { label: { type: 'string' }, next: {} }, required: ['label'] }
    })
    expect(result.manifest.$defs.Page_Pet!.properties!.items).toEqual({ type: 'array', items: { $ref: '#/$defs/Pet' } })
    expect(result.manifest.$defs.Owner).toEqual({ type: 'object', properties: { legacyId: { type: 'number' } }, required: ['legacyId'] })
    // Class with `toJSON()`: the return type of `toJSON`.
    expect(result.manifest.$defs.Money).toEqual({
      type: 'object',
      properties: { amount: { type: 'string' }, currency: { type: 'string', const: 'BRL' } },
      required: ['amount', 'currency']
    })
    expect(route('get', '/pets/:id').params).toEqual(['id'])
  })

  test('recursion uses $ref to itself', () => {
    expect(route('get', '/health').responses[200]).toEqual({ anyOf: [{ type: 'null' }, { $ref: '#/$defs/Tree' }] })
    expect(result.manifest.$defs.Tree!.properties!.children).toEqual({ type: 'array', items: { $ref: '#/$defs/Tree' } })
  })

  test('multiple statuses, z.infer, status().send()', () => {
    expect(route('post', '/pets/create').responses).toEqual({
      201: { type: 'object', properties: { name: { type: 'string' }, age: { type: 'number' }, id: { type: 'number' } }, required: ['name', 'id'] },
      400: { type: 'object', properties: { issues: { type: 'array', items: { type: 'string' } } }, required: ['issues'] }
    })
  })

  test('Router routes: fs prefix from the file, type() child, noContent, Record, bigint', () => {
    expect(route('get', '/admin/stats').responses[200]).toEqual({
      type: 'object',
      properties: { counts: { type: 'object', properties: {}, additionalProperties: { type: 'number' } }, big: { type: 'string' } },
      required: ['counts', 'big']
    })
    expect(route('delete', '/admin/users/:uid').responses).toEqual({ 204: { not: {} } })
    expect(route('put', '/admin').responses[202]).toEqual({ type: 'object', properties: { queued: { type: 'number' } }, required: ['queued'] })
  })

  test('binary bodies from file()/stream()', () => {
    expect(route('get', '/files').responses).toEqual({ 200: { type: 'string', format: 'binary' } })
  })

  test('middleware short-circuits: inferred (2 statuses) and explicit generics (AST)', () => {
    expect(Object.keys(route('get', '/secure').responses)).toEqual(['200', '401', '403'])
    expect(route('get', '/secure').responses[401]).toEqual({ type: 'object', properties: { error: { type: 'string', const: 'MISSING_TOKEN' } }, required: ['error'] })
    expect(route('get', '/legacy').responses).toEqual({
      200: { type: 'string', const: 'pong' },
      429: { type: 'object', properties: { retry: { type: 'boolean' } }, required: ['retry'] }
    })
  })

  test('controller mode: literal paths, Router prefix, json() without status, handler by reference', () => {
    expect(route('get', '/api/echo').responses[200]).toEqual({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] })
    expect(route('post', '/api/echo').source).toBe('src/main.ts')
    expect(route('get', '/ping').responses[200]).toEqual({ type: 'object', properties: { pong: { type: 'boolean' } }, required: ['pong'] })
  })

  test('exact diagnostics with file:line', () => {
    expect(result.diagnostics).toEqual([
      { message: 'non-literal path, skipped', source: 'src/main.ts:15' },
      { message: 'handler return is not AsterResponse', source: 'src/main.ts:23' },
      { message: '200 body.raw is any', source: 'src/routes/secure.ts:4' },
      { message: '200 body.big: bigint is not JSON-serializable (emitted as string)', source: 'src/routes/admin/index.ts:6' },
      { message: '200 body.ext.next: recursive anonymous type ExternalNode (emitted as {})', source: 'src/routes/pets/$id.ts:17' }
    ])
  })

  test('manifest is deterministic and matches the snapshot', () => {
    const again = new RouteTypeExtractor({ tsconfig: join(APP, 'tsconfig.json'), root: APP, routesDir: join(APP, 'src/routes') }).run(result.program as never)
    expect(RouteTypeManifestFile.render(again.manifest)).toBe(RouteTypeManifestFile.render(result.manifest))
    expect(result.manifest.routes.map(({ method, path }) => `${method} ${path}`)).toMatchSnapshot()
    expect(result.manifest).toMatchSnapshot()
  })

  test('invalid tsconfig throws a readable error', () => {
    expect(() => new RouteTypeExtractor({ tsconfig: join(APP, 'missing.json') }).run()).toThrow()
  })
})

describe('RoutePaths', () => {
  test('join/params/isUnder', () => {
    expect(RoutePaths.join('/admin', '')).toBe('/admin')
    expect(RoutePaths.join('', '')).toBe('/')
    expect(RoutePaths.join('', 'x')).toBe('/x')
    expect(RoutePaths.join('/(g)/a/', '/b/')).toBe('/a/b')
    expect(RoutePaths.params('/a/:id/:slug')).toEqual(['id', 'slug'])
    expect(RoutePaths.isUnder('/a/b.ts', '/a')).toBe(true)
    expect(RoutePaths.isUnder('/c/b.ts', '/a')).toBe(false)
  })
})

describe('asterflow generate (response types)', () => {
  let out: string
  const logs: string[] = []
  const spies = [
    spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')) }),
    spyOn(console, 'error').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')) })
  ]

  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'asterflow-typegen-'))
  })
  afterAll(async () => {
    for (const spy of spies) spy.mockRestore()
    await rm(out, { recursive: true, force: true })
  })

  const options = () => ({ directory: join(APP, 'src/routes'), out: join(out, 'routes.gen.ts'), types: true })

  test('--types writes routes.types.gen.ts, which nothing imports by itself', async () => {
    process.exitCode = 0
    await runGenerate(options())
    const types = readFileSync(join(out, RouteTypeManifestFile.fileName), 'utf-8')
    expect(types).toStartWith('// @generated by `asterflow generate --types`')
    expect(types).toContain('export default {')
    expect(types).not.toContain('globalThis')
    expect(readFileSync(join(out, 'routes.gen.ts'), 'utf-8')).not.toContain('routes.types.gen')
    expect(logs.join('\n')).toContain('src/main.ts:15: non-literal path, skipped')
    expect(logs).toContain(`Response types: ${result.manifest.routes.length} routes`)
    expect(process.exitCode).toBe(0)
  })

  test('--check: 0 when up to date, 1 when stale', async () => {
    process.exitCode = 0
    await runGenerate(options())
    await runGenerate({ ...options(), check: true })
    expect(process.exitCode).toBe(0)
    await writeFile(join(out, RouteTypeManifestFile.fileName), 'stale')
    await runGenerate({ ...options(), check: true })
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
  })

  test('without --types neither the write nor --check touches the types file', async () => {
    await rm(join(out, RouteTypeManifestFile.fileName), { force: true })
    await runGenerate({ ...options(), types: undefined })
    expect(existsSync(join(out, RouteTypeManifestFile.fileName))).toBe(false)
    process.exitCode = 0
    await runGenerate({ ...options(), types: undefined, check: true })
    expect(process.exitCode).toBe(0)
  })

  test('missing tsconfig skips types; broken tsconfig reports and fails', async () => {
    await runGenerate({ ...options(), tsconfig: join(out, 'nope.json') })
    expect(logs.join('\n')).toContain('nope.json not found')
    await writeFile(join(out, 'bad.json'), '{ not json')
    await runGenerate({ ...options(), tsconfig: join(out, 'bad.json') })
    expect(logs.join('\n')).toContain('Failed to generate response types')
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    await runGenerate({ ...options(), tsconfig: join(out, 'bad.json'), check: true })
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
  })

  test('watch: regenerates types on change, ignores generated files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterflow-typegen-watch-'))
    const watcher = await runGenerate({ ...options(), out: join(dir, 'routes.gen.ts'), watch: true })
    try {
      const count = () => logs.filter((line) => line.startsWith('Response types:')).length
      const before = count()
      await writeFile(join(dir, 'ignored.gen.ts'), '')
      await writeFile(join(dir, 'trigger.ts'), 'export {}\n')
      const until = Date.now() + 8000
      while (Date.now() < until && count() === before) await Bun.sleep(50)
      expect(count()).toBeGreaterThan(before)
    } finally {
      await watcher!.close()
      await rm(dir, { recursive: true, force: true })
    }
  }, 15000)
})
