import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAdd } from '../../../packages/cli/src/commands/add'
import { runList } from '../../../packages/cli/src/commands/list'
import { EntryGenerator } from '../../../packages/cli/src/generators/appEntry'
import { EnvGenerator } from '../../../packages/cli/src/generators/EnvGenerator'
import { PackageGenerator } from '../../../packages/cli/src/generators/packageJson'
import { ProjectDocs } from '../../../packages/cli/src/generators/ProjectDocs'
import { ProjectGenerator } from '../../../packages/cli/src/generators/ProjectGenerator'
import { ProjectPlan } from '../../../packages/cli/src/generators/ProjectPlan'
import { ProjectWriter } from '../../../packages/cli/src/generators/ProjectWriter'
import { RUNTIMES } from '../../../packages/cli/src/registry/runtimes'
import { ExampleContext, ExampleSpec } from '../../../packages/cli/src/registry/catalog/ExampleSpec'
import { PluginSpec } from '../../../packages/cli/src/registry/catalog/PluginSpec'
import { CATEGORY_LABELS, PluginCatalog, pluginCatalog } from '../../../packages/cli/src/registry/catalog/PluginCatalog'

const dirs: string[] = []
const originalFetch = globalThis.fetch
const bun = RUNTIMES.bun!

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'asterflow-cli-reg-'))
  dirs.push(dir)
  return dir
}

function offline(): void {
  globalThis.fetch = Object.assign(async () => new Response(null, { status: 500 }), { preconnect: async () => {} })
}

afterEach(async () => {
  globalThis.fetch = originalFetch
  process.exitCode = 0
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const ALL = ['fs', 'multipart', 'cors', 'helmet', 'cookie', 'openapi', 'jwt', 'auth', 'rate-limit', 'session', 'csrf', 'compression', 'static', 'http-proxy', 'websocket']

describe('PluginCatalog', () => {
  test('lists all 15 plugins, grouped by category', () => {
    expect(pluginCatalog.ids.sort()).toEqual([...ALL].sort())
    const grouped = pluginCatalog.byCategory()
    expect(grouped.flatMap(([, specs]) => specs).length).toBe(15)
    for (const [category] of grouped) expect(CATEGORY_LABELS[category]).toBeString()
  })

  test('every importName / extra import is a real export of the workspace package', async () => {
    for (const spec of pluginCatalog.all()) {
      const mod: Record<string, unknown> = await import(spec.packageName)
      expect(typeof mod[spec.importName]).not.toBe('undefined')
      for (const name of spec.extraImports) expect(typeof mod[name]).toBe('function')
    }
  })

  test('resolve adds transitive dependencies, orders by weight and reports unknown ids', () => {
    const { plugins, added, unknown } = pluginCatalog.resolve(['compression', 'auth', 'csrf', 'nope', 'auth', 'cors'])
    expect(plugins.map((spec) => spec.id)).toEqual(['cors', 'cookie', 'csrf', 'jwt', 'auth', 'compression'])
    expect(added).toEqual([{ id: 'jwt', requiredBy: 'auth' }, { id: 'cookie', requiredBy: 'auth' }])
    expect(unknown).toEqual(['nope'])
    // an explicitly requested dependency does not appear as "added"
    expect(pluginCatalog.resolve(['session', 'cookie']).added).toEqual([])
  })

  test('recommendations and a custom catalog', () => {
    const csrf = pluginCatalog.get('csrf')!
    expect(pluginCatalog.recommendations([csrf])).toEqual(['csrf works best with session (asterflow add session)'])
    expect(pluginCatalog.recommendations([csrf], new ExampleContext(['session']))).toEqual([])
    const tiny = new PluginCatalog([csrf])
    expect(tiny.ids).toEqual(['csrf'])
    expect(tiny.get('fs')).toBeUndefined()
  })

  test('use snippets: defaults, context-dependent options, imports', () => {
    const openapi = pluginCatalog.get('openapi')!
    expect(openapi.useCall(new ExampleContext(['openapi']))).not.toContain('securitySchemes')
    expect(openapi.useCall(new ExampleContext(['openapi', 'jwt']))).not.toContain('securitySchemes')
    expect(pluginCatalog.get('helmet')!.useCall(new ExampleContext([]))).toBe('use(helmetPlugin)')
    expect(pluginCatalog.get('auth')!.importLine()).toBe('import { authPlugin, BearerStrategy } from \'@asterflow/auth\'')
    expect(pluginCatalog.get('auth')!.entryImports(new ExampleContext([]))).toEqual(['import { jwt } from \'./lib/jwt\''])
    expect(pluginCatalog.get('cors')!.entryImports(new ExampleContext([]))).toEqual([])
    expect(pluginCatalog.get('cors')!.files(new ExampleContext([])).map((file) => file.path)).toEqual(['src/lib/env.ts'])
    expect(pluginCatalog.get('helmet')!.files(new ExampleContext([]))).toEqual([])
    // secrets via src/lib/env.ts (clear failure when missing), the rest via process.env
    for (const spec of pluginCatalog.all()) {
      for (const env of spec.env) expect(spec.useCall(new ExampleContext(ALL)) + spec.files(new ExampleContext(ALL)).map((file) => file.content).join('') + spec.examples.map((example) => example.render(new ExampleContext(ALL))).join('')).toContain(env.secret ? `env.require('${env.name}')` : `process.env.${env.name}`)
    }
  })
})

describe('ExampleSpec', () => {
  test('file paths follow the routing mode', () => {
    const fs = new ExampleContext(['fs', 'websocket'])
    const plain = new ExampleContext(['websocket'])
    const examples = pluginCatalog.allExamples()
    const ws = examples.find((example) => example.id === 'ws-echo')!
    const hello = examples.find((example) => example.id === 'hello')!
    expect(ws.file(fs)).toBe('src/routes/ws/echo/$room/index.ts')
    expect(ws.file(plain)).toBe('src/examples/wsEcho.ts')
    expect(hello.file(fs)).toBe('src/routes/index.ts')
    expect(ws.render(fs)).toContain('export default new Method()\n  .type(Method.GET)')
    expect(ws.render(plain)).toContain('export const wsEcho = new Method({ path: \'/ws/echo/:room\' })\n  .type(Method.GET)')
    expect(ws.available(plain)).toBe(true)
    expect(ws.available(new ExampleContext([]))).toBe(false)
  })

  test('every example declares its verb with .type(); fs mode never declares a path', () => {
    const fs = new ExampleContext(['fs', ...ALL])
    const plain = new ExampleContext(ALL.filter((id) => id !== 'fs'))
    for (const example of pluginCatalog.allExamples()) {
      const verb = `.type(Method.${example.method})`
      const fsCode = example.render(fs)
      const plainCode = example.render(plain)
      expect(fsCode).toContain(`new Method()\n  ${verb}`)
      expect(fsCode).not.toContain('path:')
      expect(fsCode).not.toContain('.path(')
      expect(fsCode).not.toMatch(/new Method\(\{|Method\.type\(/)
      expect(plainCode).toContain(`new Method({ path: '${example.urlPath}' })\n  ${verb}`)
      for (const code of [fsCode, plainCode]) {
        expect(code).not.toContain('methods:')
        // openapi documents everything on its own: only /pets enriches with .openapi()
        if (example.id !== 'pets') expect(code).not.toContain('.openapi(')
      }
      // the generated file maps back to the same URL (@asterflow/fs rule)
      const url = '/' + example.file(fs).replace(/^src\/routes\//, '').replace(/\.ts$/, '').replace(/(^|\/)index$/, '').replace(/\$(\w+)/g, ':$1')
      expect(url.replace(/\/$/, '') || '/').toBe(example.urlPath)
    }
    expect(new ExampleContext(['fs']).route('DELETE', '/x')).toBe('new Method()\n  .type(Method.DELETE)')
    expect(new ExampleContext([]).route('PUT', '/x')).toBe('new Method({ path: \'/x\' })\n  .type(Method.PUT)')
    expect(pluginCatalog.allExamples().find((example) => example.id === 'login')!.render(fs)).toContain('.type(Method.POST)\n  .schema(Credentials)')
  })

  test('examples adapt to the other selected plugins', () => {
    const login = pluginCatalog.allExamples().find((example) => example.id === 'login')!
    const bare = login.render(new ExampleContext(['jwt']))
    expect(bare).not.toContain('.openapi(')
    expect(bare).not.toContain('.csrf(false)')
    expect(bare).not.toContain('.rateLimit(')
    const rich = login.render(new ExampleContext(['jwt', 'openapi', 'csrf', 'rate-limit', 'fs']))
    expect(rich).not.toContain('.openapi(')
    expect(rich).toContain('.csrf(false)')
    expect(rich).toContain('.rateLimit({ limit: 5')
    expect(rich).toContain('from \'../../../lib/jwt\'')
    expect(pluginCatalog.allExamples().find((example) => example.id === 'upload')!.render(new ExampleContext(['multipart', 'csrf']))).toContain('X-CSRF-Token')
  })
})

describe('ProjectPlan and generators', () => {
  test('example selection: all, none, subset, add mode', () => {
    expect(new ProjectPlan({ runtime: bun, pluginIds: ['jwt'] }).examples.map((example) => example.id)).toEqual(['hello', 'login', 'me'])
    expect(new ProjectPlan({ runtime: bun, pluginIds: ['jwt'], examples: false }).examples).toEqual([])
    expect(new ProjectPlan({ runtime: bun, pluginIds: ['jwt'], examples: ['me'] }).examples.map((example) => example.id)).toEqual(['me'])
    const add = new ProjectPlan({ runtime: bun, pluginIds: ['auth'], existingPluginIds: ['jwt', 'fs'] })
    expect(add.plugins.map((spec) => spec.id)).toEqual(['cookie', 'auth'])
    expect(add.added).toEqual([{ id: 'cookie', requiredBy: 'auth' }])
    expect(add.examples.map((example) => example.id)).toEqual(['cookie-set', 'cookie-read', 'admin'])
    expect(add.usesFs).toBe(true)
    expect(add.notes()).toEqual(['Added cookie (required by auth)'])
    expect(new ProjectPlan({ runtime: bun, pluginIds: ['x'] }).unknown).toEqual(['x'])
  })

  test('EntryGenerator: single chain for all plugins, fs and runtime', () => {
    const entry = new EntryGenerator()
    const everyPlugin = (): string => entry.render(new ProjectPlan({ runtime: bun, pluginIds: ALL }))
    const small = entry.render(new ProjectPlan({ runtime: RUNTIMES.node!, pluginIds: ['cors', 'jwt'] }))
    expect(small).toContain('export default new AsterFlow()')
    expect(small).toContain('.use(corsPlugin')
    for (const name of ['hello', 'publicCors', 'login', 'me']) expect(small).toContain(`\n  .controller(${name})`)
    expect(small).not.toContain('.group(')
    expect(small).toContain('import { env } from \'./lib/env\'')
    expect(small).toContain('export default new AsterFlow')
    expect(small).not.toContain('const app')
    // no plugins: direct chain
    expect(entry.render(new ProjectPlan({ runtime: bun, pluginIds: [] }))).toContain('export default new AsterFlow')
    expect(small).not.toContain('routes.gen')

    const fs = entry.render(new ProjectPlan({ runtime: bun, pluginIds: ['fs', 'auth'] }))
    expect(fs).toContain('import \'./routes.gen\'')
    expect(fs).toContain('import { jwt } from \'./lib/jwt\'')
    expect(fs).not.toContain('.controller(')

    // Multi-line options: body at 4 spaces and `})` at 2, aligned with the chain.
    const multi = new PluginSpec({
      id: 'multi', packageName: '@x/multi', importName: 'multiPlugin', category: 'docs', description: 'x', order: 1, usageNote: 'x',
      options: () => '{\n    a: 1,\n    b: 2\n  }'
    })
    const multiEntry = entry.render(new ProjectPlan({ runtime: bun, pluginIds: ['multi'], catalog: new PluginCatalog([multi]), examples: false }))
    expect(multiEntry).toContain('\n  .use(multiPlugin, {\n    a: 1,\n    b: 2\n  })\n  .listen')
    for (const source of [everyPlugin(), fs]) expect(source).not.toMatch(/^ {4}\}\)$/m)

    const many = entry.render(new ProjectPlan({ runtime: bun, pluginIds: ALL.filter((id) => id !== 'fs') }))
    expect(many).toContain('\n  .use(compressionPlugin')
    expect(many).toContain('\n  .controller(')
    expect(many).not.toContain('TS2589')
    expect(many.indexOf('use(cookiePlugin')).toBeLessThan(many.indexOf('use(sessionPlugin'))
    expect(many.indexOf('use(jwtPlugin')).toBeLessThan(many.indexOf('use(authPlugin'))
    expect(many.trimEnd().split('\n').filter((line) => line.startsWith('  .use(')).at(-1)).toContain('compressionPlugin')
  })

  test('ExampleSpec: needs extra plugins and declares npm dependencies', () => {
    const spec = new ExampleSpec({ id: 'x', plugin: 'auth', method: 'GET', urlPath: '/x', exportName: 'x', summary: '', needs: ['session'], dependencies: ['zod'], render: () => '' })
    expect(spec.available(new ExampleContext(['auth']))).toBe(false)
    expect(spec.available(new ExampleContext(['auth', 'session']))).toBe(true)
    expect(spec.dependencies).toEqual(['zod'])
    expect(new ProjectPlan({ runtime: bun, pluginIds: ['cors'] }).extraDependencies).toEqual(['@asterflow/router'])
    expect(new ProjectPlan({ runtime: bun, pluginIds: ['cookie'] }).extraDependencies).toEqual(['@asterflow/router', 'zod'])
    expect(new ProjectPlan({ runtime: bun, pluginIds: ['cookie'], examples: false }).extraDependencies).toEqual([])
    expect(new ProjectPlan({ runtime: bun, pluginIds: [], examples: false }).extraDependencies).toEqual([])
  })

  test('EnvGenerator writes placeholders, random secrets and merges idempotently', () => {
    const env = new EnvGenerator(() => 'RANDOM')
    const vars = pluginCatalog.resolve(['auth', 'cors']).plugins.flatMap((spec) => spec.env)
    const example = env.example(vars)
    expect(example).toContain('JWT_SECRET=change-me')
    expect(example).toContain('CORS_ORIGIN=http://localhost:5173')
    expect(env.local(vars)).toContain('COOKIE_SECRET=RANDOM')
    expect(env.merge(example, vars, false)).toBe(example)
    const merged = env.merge('FOO=1', vars, true)
    expect(merged.startsWith('FOO=1\n#')).toBe(true)
    expect(env.merge('', vars, true)).toBe(env.local(vars))
    expect(new EnvGenerator().local(vars)).toMatch(/JWT_SECRET=[0-9a-f]{64}/)
  })

  test('ProjectDocs and PackageGenerator', async () => {
    offline()
    const plan = new ProjectPlan({ runtime: bun, pluginIds: ['jwt'] })
    const docs = new ProjectDocs()
    const readme = docs.render('demo', plan)
    expect(readme).toContain('## Environment')
    expect(readme).toContain('| POST | `/auth/login` | `src/examples/login.ts`')
    expect(docs.render('demo', new ProjectPlan({ runtime: bun, pluginIds: ['fs'], examples: false }))).not.toContain('## Example routes')
    expect(docs.render('demo', new ProjectPlan({ runtime: bun, pluginIds: ['fs'] }))).toContain('asterflow generate')
    expect(docs.render('demo', new ProjectPlan({ runtime: bun, pluginIds: [] }))).not.toContain('## Plugins')

    const pkg = JSON.parse(await new PackageGenerator().render('demo', plan))
    expect(pkg.dependencies['@asterflow/jwt']).toBeString()
    expect(pkg.dependencies['@asterflow/router']).toBeString()
    const none = JSON.parse(await new PackageGenerator().render('demo', new ProjectPlan({ runtime: bun, pluginIds: ['helmet'], examples: false })))
    expect(none.dependencies['@asterflow/router']).toBeUndefined()

    const files = await new ProjectGenerator(new EnvGenerator(() => 'R')).files('demo', new ProjectPlan({ runtime: bun, pluginIds: ['helmet'] }))
    expect(files.map((file) => file.path)).toEqual(['package.json', 'src/index.ts', 'src/examples/hello.ts', 'README.md'])
  })

  test('ProjectWriter never overwrites in add mode', async () => {
    const dir = await tempDir()
    const writer = new ProjectWriter(dir, { overwrite: false })
    expect(await writer.write({ path: 'a/b.ts', content: 'one' })).toEqual({ path: 'a/b.ts', outcome: 'written' })
    expect(await writer.write({ path: 'a/b.ts', content: 'one' })).toEqual({ path: 'a/b.ts', outcome: 'unchanged' })
    expect(await writer.write({ path: 'a/b.ts', content: 'two' })).toEqual({ path: 'a/b.ts.example', outcome: 'example' })
    expect(await writer.write({ path: 'a/b.ts', content: 'two' })).toEqual({ path: 'a/b.ts.example', outcome: 'unchanged' })
    expect(await readFile(join(dir, 'a/b.ts'), 'utf-8')).toBe('one')
    expect(await new ProjectWriter(dir, { dryRun: true }).write({ path: 'c.ts', content: 'x' })).toEqual({ path: 'c.ts', outcome: 'dry-run' })
    expect(existsSync(join(dir, 'c.ts'))).toBe(false)
    expect(await new ProjectWriter(dir).writeAll([{ path: 'a/b.ts', content: 'three' }])).toEqual([{ path: 'a/b.ts', outcome: 'written' }])
  })
})

describe('add and list commands', () => {
  async function project(deps: Record<string, string> = {}): Promise<string> {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: deps }))
    return dir
  }

  test('add writes examples, env and package.json; second run is a no-op', async () => {
    offline()
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const dir = await project({ '@asterflow/fs': '^2.2.0' })
    await writeFile(join(dir, '.env'), 'EXISTING=1\n')

    await runAdd({ names: ['auth', 'session'], directory: dir, install: false })
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'))
    expect(Object.keys(pkg.dependencies)).toEqual(['@asterflow/auth', '@asterflow/cookie', '@asterflow/fs', '@asterflow/jwt', '@asterflow/router', '@asterflow/session', 'zod'])
    expect(existsSync(join(dir, 'src/routes/admin/index.ts'))).toBe(true)
    expect(existsSync(join(dir, 'src/routes/auth/login/index.ts'))).toBe(true)
    expect(existsSync(join(dir, 'src/lib/jwt.ts'))).toBe(true)
    expect(await readFile(join(dir, '.env'), 'utf-8')).toMatch(/^EXISTING=1\n[\s\S]*JWT_SECRET=[0-9a-f]{64}/)
    expect(await readFile(join(dir, '.env.example'), 'utf-8')).toContain('COOKIE_SECRET=change-me')

    const snapshot = async (): Promise<string[]> => Promise.all(['package.json', '.env', '.env.example', 'src/routes/admin/index.ts'].map((file) => readFile(join(dir, file), 'utf-8')))
    const before = await snapshot()
    await runAdd({ names: 'auth,session', directory: dir, install: false })
    expect(await snapshot()).toEqual(before)
    expect(existsSync(join(dir, 'src/routes/admin/index.ts.example'))).toBe(false)
    log.mockRestore()
  })

  test('add rate-limit re-renders existing examples as *.example copies', async () => {
    offline()
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const dir = await project({ '@asterflow/fs': '^2.2.0' })
    await runAdd({ names: 'jwt', directory: dir, install: false })
    const login = join(dir, 'src/routes/auth/login/index.ts')
    const original = await readFile(login, 'utf-8')
    expect(original).not.toContain('.rateLimit(')

    await runAdd({ names: 'rate-limit', directory: dir, install: false })
    expect(await readFile(login, 'utf-8')).toBe(original)
    expect(await readFile(`${login}.example`, 'utf-8')).toContain('.rateLimit(')
    expect(log.mock.calls.flat().join('\n')).toContain('Existing examples could use rate-limit')
    log.mockRestore()
  })

  test('add keeps user files, supports dry-run and non-fs hints', async () => {
    offline()
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const error = spyOn(console, 'error').mockImplementation(() => {})

    const dir = await project()
    await mkdir(join(dir, 'src/examples'), { recursive: true })
    await writeFile(join(dir, 'src/examples/publicCors.ts'), '// mine')
    await runAdd({ names: 'cors', directory: dir, dryRun: true })
    expect(JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')).dependencies).toEqual({})
    expect(existsSync(join(dir, '.env.example'))).toBe(false)

    await writeFile(join(dir, 'yarn.lock'), '')
    await runAdd({ names: 'cors', directory: dir, install: false })
    expect(await readFile(join(dir, 'src/examples/publicCors.ts'), 'utf-8')).toBe('// mine')
    expect(existsSync(join(dir, 'src/examples/publicCors.ts.example'))).toBe(true)
    expect(log.mock.calls.flat().join('\n')).toContain('app.controller(publicCors)')

    await runAdd({ names: 'helmet', directory: dir, examples: false, install: false })
    expect(JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')).dependencies['@asterflow/helmet']).toBeString()

    await runAdd({ names: 'nope', directory: dir })
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    await runAdd({ names: 'cors', directory: join(dir, 'missing') })
    expect(process.exitCode).toBe(1)
    log.mockRestore()
    error.mockRestore()
  })

  test('add in a bare project adds router + zod, warns about a removed adapter and writes a reference entry', async () => {
    offline()
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const error = spyOn(console, 'error').mockImplementation(() => {})
    const dir = await project({ express: '^5.0.0' })
    await runAdd({ names: 'cookie', directory: dir, install: false })
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'))
    expect(Object.keys(pkg.dependencies)).toEqual(['@asterflow/cookie', '@asterflow/router', 'express', 'zod'])
    expect(pkg.dependencies.zod).toBe(ProjectPlan.EXTERNAL_VERSIONS.zod)
    const output = log.mock.calls.flat().join('\n') + error.mock.calls.flat().join('\n')
    expect(output).toContain('This project depends on express, which AsterFlow 3 has no adapter for: the generated scripts run on Node.js (native http).')
    expect(output).toContain('docs/migration/2.x-to-3.0.md')
    expect(output).toContain('import ./lib/env first')
    const entry = await readFile(join(dir, 'src/index.ts'), 'utf-8')
    expect(entry).toContain('new AsterFlow()')
    expect(entry).toContain('  .controller(cookieSet)\n  .controller(cookieRead)\n')
    expect(await readFile(join(dir, 'src/lib/env.ts'), 'utf-8')).toContain('is missing')

    // openapi afterwards: documents everything on its own, so no *.example copy of the example; the entry becomes .example
    await writeFile(join(dir, 'src/index.ts'), '// mine')
    await runAdd({ names: 'openapi', directory: dir, install: false })
    expect(existsSync(join(dir, 'src/examples/cookieSet.ts.example'))).toBe(false)
    expect(await readFile(join(dir, 'src/examples/cookieSet.ts'), 'utf-8')).not.toContain('.openapi(')
    expect(await readFile(join(dir, 'src/index.ts'), 'utf-8')).toBe('// mine')
    expect(await readFile(join(dir, 'src/index.ts.example'), 'utf-8')).toContain('openapiPlugin')
    expect(log.mock.calls.flat().join('\n') + error.mock.calls.flat().join('\n')).toMatch(/\d+ \*\.example file\(s\) written.*delete them/)

    // old project with cookie (no lib/env.ts) + node via the start script
    const old = await tempDir()
    await writeFile(join(old, 'package.json'), JSON.stringify({ scripts: { start: 'node dist/index.mjs' }, dependencies: { '@asterflow/cookie': '1', '@asterflow/fs': '1' } }))
    await runAdd({ names: 'helmet', directory: old, install: false })
    expect(existsSync(join(old, 'src/lib/env.ts'))).toBe(true)
    expect(await readFile(join(old, 'src/index.ts'), 'utf-8')).toContain('new AsterFlow()')
    log.mockRestore()
    error.mockRestore()
  })

  test('add picks the runtime of the start script, and Node for an Express or Fastify project without one', async () => {
    offline()
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const cases = [
      { dependencies: {}, start: undefined, runtime: 'bun', warned: false },
      { dependencies: { express: '^5.0.0' }, start: 'bun dist/index.mjs', runtime: 'bun', warned: true },
      { dependencies: { fastify: '^5.0.0' }, start: 'node dist/index.mjs', runtime: 'node', warned: true },
      { dependencies: { express: '^5.0.0', fastify: '^5.0.0' }, start: 'tsx src/index.ts', runtime: 'node', warned: true }
    ]
    for (const { dependencies, start, runtime, warned } of cases) {
      log.mockClear()
      const dir = await tempDir()
      await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { start }, dependencies }))
      await runAdd({ names: 'helmet', directory: dir, install: false })
      expect(await readFile(join(dir, 'src/index.ts'), 'utf-8')).toContain('export default new AsterFlow()')
      expect(log.mock.calls.flat().join('\n').includes(`AsterFlow 3 has no adapter for: the generated scripts run on ${runtime === 'bun' ? 'Bun' : 'Node.js'}`)).toBe(warned)
    }
    log.mockRestore()
  })

  test('list prints categories, examples and JSON', () => {
    const log = spyOn(console, 'log').mockImplementation(() => {})
    runList()
    expect(log.mock.calls.flat().join('\n')).toContain('POST /auth/login')
    log.mockClear()
    runList({ json: true })
    const rows = JSON.parse(String(log.mock.calls[0]![0]))
    expect(rows).toHaveLength(15)
    expect(rows.find((row: { id: string }) => row.id === 'auth').requires).toEqual(['jwt', 'cookie'])
    log.mockRestore()
  })
})
