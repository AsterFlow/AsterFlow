import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runInit } from '../packages/cli/src/commands/init'
import { ExampleContext } from '../packages/cli/src/registry/catalog/ExampleSpec'
import { pluginCatalog } from '../packages/cli/src/registry/catalog/PluginCatalog'

/*
 * Scaffolding matrix: generates real projects in temporary directories, checks
 * the files, runs `tsc` against the local workspace packages and boots an app.
 */

const REPO = resolve(import.meta.dir, '..')
const ALL = pluginCatalog.ids
const SECURITY = ['cors', 'helmet', 'cookie', 'session', 'csrf', 'jwt', 'auth', 'rate-limit']
const originalFetch = globalThis.fetch
let root = ''

interface Case { name: string, plugins: string[], fs: boolean, adapter?: string }

const CASES: Case[] = [
  ...ALL.filter((id) => id !== 'fs').flatMap((id) => [
    { name: `${id}-fs`, plugins: ['fs', id], fs: true },
    { name: `${id}-plain`, plugins: [id], fs: false }
  ]),
  { name: 'fs-only', plugins: ['fs'], fs: true },
  { name: 'security-fs', plugins: ['fs', ...SECURITY], fs: true },
  { name: 'security-plain', plugins: SECURITY, fs: false },
  { name: 'all-fs', plugins: ALL, fs: true },
  { name: 'all-plain', plugins: ALL.filter((id) => id !== 'fs'), fs: false },
  // Other runtimes: entry with its own preamble/listen + plugins.
  { name: 'node-plain', plugins: ['cors', 'cookie', 'jwt', 'websocket', 'multipart'], fs: false, adapter: 'node' },
  { name: 'express-fs', plugins: ['fs', 'helmet', 'auth', 'csrf', 'openapi'], fs: true, adapter: 'express' },
  { name: 'fastify-plain', plugins: ['cors', 'session', 'rate-limit', 'static'], fs: false, adapter: 'fastify' }
]

/** Same mapping as `packages/tsconfig.base.json`, but absolute. */
const PATHS = {
  '@asterflow/*': [join(REPO, 'packages/*/src/index.ts'), join(REPO, 'plugins/*/src/index.ts')],
  asterflow: [join(REPO, 'core/src/index.ts')]
}

async function scaffold(name: string, plugins: string[], extra: Record<string, unknown> = {}): Promise<string> {
  const dir = join(root, name)
  await runInit({ directory: dir, name: 'demo-app', adapter: 'bun', plugins: plugins.join(','), install: false, git: false, yes: true, packageManager: 'bun', ...extra })
  return dir
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'asterflow-cli-matrix-'))
  // Resolves zod/@types/bun from the workspace; the @asterflow packages come from `paths`.
  await symlink(join(REPO, 'node_modules'), join(root, 'node_modules'), 'dir')
  globalThis.fetch = Object.assign(async () => new Response(null, { status: 500 }), { preconnect: async () => {} })
  const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
  const log = spyOn(console, 'log').mockImplementation(() => {})
  // init already runs `asterflow generate` when @asterflow/fs is present.
  for (const entry of CASES) await scaffold(entry.name, entry.plugins, entry.adapter ? { adapter: entry.adapter } : {})
  out.mockRestore()
  log.mockRestore()
  globalThis.fetch = originalFetch
})

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

describe('scaffold matrix', () => {
  test.each(CASES)('$name: example files, env and README', async ({ name, plugins, fs, adapter }) => {
    const dir = join(root, name)
    expect(existsSync(join(dir, 'src/routes.gen.ts'))).toBe(fs)
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'))
    const selected = pluginCatalog.resolve(plugins)
    const entry = await readFile(join(dir, 'src/index.ts'), 'utf-8')
    for (const spec of selected.plugins) expect(entry).toContain(`use(${spec.importName}`)
    expect(entry.includes('import \'./routes.gen\'')).toBe(fs)

    for (const spec of selected.plugins) {
      for (const example of spec.examples) {
        const file = fs ? `src/routes/${example.urlPath.replace(/^\//, '').replace(/:(\w+)/g, '$$$1')}/index.ts` : `src/examples/${example.exportName}.ts`
        expect(existsSync(join(dir, file))).toBe(true)
        for (const dep of example.dependencies) expect(pkg.dependencies[dep]).toBeString()
        if (!fs) expect(entry).toContain(example.exportName)
      }
    }

    const vars = selected.plugins.flatMap((spec) => spec.env)
    if (vars.length > 0) {
      const example = await readFile(join(dir, '.env.example'), 'utf-8')
      const local = await readFile(join(dir, '.env'), 'utf-8')
      for (const env of vars) {
        expect(example).toContain(`${env.name}=`)
        if (env.secret) {
          expect(example).toContain(`${env.name}=change-me`)
          expect(local).toMatch(new RegExp(`${env.name}=[0-9a-f]{64}`))
        }
      }
      expect(await readFile(join(dir, '.gitignore'), 'utf-8')).toContain('.env')
      expect(pkg.scripts.start).toBe(adapter && adapter !== 'bun' ? 'node dist/index.mjs' : 'bun dist/index.mjs')
      expect(await readFile(join(dir, 'src/lib/env.ts'), 'utf-8')).toContain('is missing')
    } else {
      expect(existsSync(join(dir, '.env.example'))).toBe(false)
    }
    expect(existsSync(join(dir, 'public/index.html'))).toBe(plugins.includes('static'))
    expect(await readFile(join(dir, 'README.md'), 'utf-8')).toContain('# demo-app')
  })

  test('examples never call .openapi() (except the /pets enrichment); fs files declare no path', async () => {
    for (const { name, plugins, fs } of CASES) {
      for (const spec of pluginCatalog.resolve(plugins).plugins) {
        for (const example of spec.examples) {
          const file = fs ? `src/routes/${example.urlPath.replace(/^\//, '').replace(/:(\w+)/g, '$$$1')}/index.ts` : `src/examples/${example.exportName}.ts`
          const code = await readFile(join(root, name, file), 'utf-8')
          expect(code).toContain(`new Method${fs ? '()' : `({ path: '${example.urlPath}' })`}\n  .type(Method.${example.method})`)
          if (fs) expect(code).not.toMatch(/path:|\.path\(|Method\.type\(/)
          if (example.id !== 'pets') expect(code).not.toContain('.openapi(')
        }
      }
    }
  })

  test('--no-examples and --routes subsets', async () => {
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    const none = await scaffold('no-examples', ['fs', 'jwt'], { examples: false })
    expect(existsSync(join(none, 'src/routes'))).toBe(false)
    const subset = await scaffold('subset', ['jwt'], { routes: 'me' })
    expect(existsSync(join(subset, 'src/examples/me.ts'))).toBe(true)
    expect(existsSync(join(subset, 'src/examples/login.ts'))).toBe(false)
    await scaffold('bad-route', ['jwt'], { routes: 'nope' })
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    await scaffold('bad-plugin', ['nope'])
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    out.mockRestore()
  })

  test('every generated project typechecks against the workspace packages', async () => {
    await writeFile(join(root, 'tsconfig.json'), JSON.stringify({
      extends: join(REPO, 'packages/cli/templates/tsconfig.json'),
      compilerOptions: { types: ['bun'], paths: PATHS },
      include: CASES.map((entry) => `${entry.name}/src`)
    }, null, 2))
    const proc = Bun.spawn([join(REPO, 'node_modules/.bin/tsc'), '--noEmit', '-p', join(root, 'tsconfig.json')], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    const output = await new Response(proc.stdout).text()
    await proc.exited
    // Only errors from the generated projects: WIP from other workflows in plugins/** does not count here.
    const ours = output.split('\n').filter((line) => line.startsWith(root) || /^[\w-]+\/src\//.test(line))
    expect(ours).toEqual([])
  }, 240_000)
})

/** Free port: the OS picks it (port 0) and we release it right away. */
function freePort(): number {
  const probe = Bun.serve({ port: 0, fetch: () => new Response(null) })
  const port = probe.port!
  probe.stop(true)
  return port
}

/**
 * Boots a generated project and waits for `probe` to answer: `bun run src/index.ts`, or the
 * bundle started by the generated `start` script for the adapters that run on Node.
 */
class BootedApp {
  base = ''
  logs = ''
  #proc: ReturnType<typeof Bun.spawn> | undefined

  async start(name: string, plugins: string[], probe: string, env: Record<string, string> = {}, adapter = 'bun'): Promise<void> {
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const dir = await scaffold(name, plugins, { adapter })
    out.mockRestore()
    log.mockRestore()
    // Bun honors the project's tsconfig `paths` at runtime.
    const tsconfig = JSON.parse(await readFile(join(dir, 'tsconfig.json'), 'utf-8'))
    tsconfig.compilerOptions.paths = PATHS
    await writeFile(join(dir, 'tsconfig.json'), JSON.stringify(tsconfig))

    const port = freePort()
    this.base = `http://127.0.0.1:${port}`
    let command = [process.execPath, 'run', 'src/index.ts']
    if (adapter !== 'bun') {
      // tsdown, which the generated project uses and which keeps the dependencies external, is not
      // installed here. url-ast reads its .wasm next to itself, so it cannot be inlined.
      const build = Bun.spawnSync([process.execPath, 'build', 'src/index.ts', '--target=node', '--format=esm', '--outfile=dist/index.mjs', '--external=url-ast', '--external=kfg'], { cwd: dir })
      if (build.exitCode !== 0) throw new Error(`the bundle failed:\n${build.stderr}`)
      command = (JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')) as { scripts: { start: string } }).scripts.start.split(' ')
    }
    this.#proc = Bun.spawn(command, { cwd: dir, env: { ...process.env, ...env, PORT: String(port), NODE_ENV: 'development' }, stdout: 'pipe', stderr: 'pipe' })
    void new Response(this.#proc.stderr as ReadableStream).text().then((text) => { this.logs += text })
    for (let attempt = 0; attempt < 150; attempt++) {
      try {
        if ((await fetch(`${this.base}${probe}`)).ok) return
      } catch {
        // still starting
      }
      await Bun.sleep(100)
    }
    throw new Error(`app did not boot:\n${this.logs}`)
  }

  stop(): void {
    this.#proc?.kill()
  }
}

/** Every selected example route appears in /openapi.json with its verb and OpenAPI path (`:x` -> `{x}`). */
async function expectDocumented(base: string, plugins: string[]): Promise<void> {
  const spec = await (await fetch(`${base}/openapi.json`)).json() as { paths: Record<string, Record<string, unknown>>, components?: { securitySchemes?: Record<string, unknown> } }
  const ctx = new ExampleContext(plugins)
  const examples = pluginCatalog.allExamples().filter((example) => example.available(ctx))
  expect(examples.length).toBeGreaterThan(5)
  for (const example of examples) {
    const path = example.urlPath.replace(/:(\w+)/g, '{$1}')
    expect(Object.keys(spec.paths)).toContain(path)
    expect(Object.keys(spec.paths[path]!)).toContain(example.method.toLowerCase())
  }

  // Every declared scheme is used by some operation (no orphan `bearer` duplicating `bearerAuth`).
  const operations = Object.values(spec.paths).flatMap((item) => Object.values(item) as Operation[])
  const used = new Set(operations.flatMap((operation) => (operation.security ?? []).flatMap((requirement) => Object.keys(requirement))))
  for (const scheme of Object.keys(spec.components?.securitySchemes ?? {})) expect(used).toContain(scheme)

  // Inferred inputs: cookies from `.cookies()` and the csrf header on unsafe methods.
  const parameters = (path: string, verb: string): string[] => ((spec.paths[path]?.[verb] as Operation | undefined)?.parameters ?? []).map((parameter) => `${parameter.in}:${parameter.name}`)
  if (plugins.includes('cookie')) expect(parameters('/cookies/read', 'get')).toContain('cookie:greeting')
  if (plugins.includes('csrf')) {
    expect(parameters('/csrf/submit', 'post')).toContain('header:X-CSRF-Token')
    if (plugins.includes('multipart')) expect(parameters('/upload', 'post')).toContain('header:X-CSRF-Token')
    expect(parameters('/csrf/token', 'get')).not.toContain('header:X-CSRF-Token')
  }
}

interface Operation {
  security?: Record<string, unknown>[]
  parameters?: { in: string, name: string }[]
}

const json = async (response: Response): Promise<{ data: Record<string, unknown> } & Record<string, unknown>> => response.json() as never
const cookiesOf = (response: Response): string => response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')

describe('generated app boots and answers its example routes (fs mode)', () => {
  const PLUGINS = ['fs', 'cookie', 'session', 'csrf', 'jwt', 'auth', 'rate-limit', 'openapi', 'websocket', 'static', 'cors', 'helmet', 'multipart', 'http-proxy']
  const app = new BootedApp()
  let upstream: ReturnType<typeof Bun.serve> | undefined
  let base = ''

  beforeAll(async () => {
    // Fake upstream for the http-proxy example (PROXY_TARGET).
    upstream = Bun.serve({ port: 0, fetch: (request) => Response.json({ upstream: true, path: new URL(request.url).pathname }) })
    await app.start('boot', PLUGINS, '/health', { PROXY_TARGET: `http://127.0.0.1:${upstream.port}` })
    base = app.base
  }, 30_000)

  afterAll(() => {
    app.stop()
    upstream?.stop(true)
  })

  test('init generated the route manifest', () => {
    expect(existsSync(join(root, 'boot/src/routes.gen.ts'))).toBe(true)
  })

  test('hello, health, static and docs', async () => {
    expect((await fetch(`${base}/`)).status).toBe(200)
    expect((await fetch(`${base}/static/index.html`)).status).toBe(200)
    expect((await fetch(`${base}/docs`)).status).toBe(200)
  })

  test('/openapi.json documents every example route (no .openapi() needed)', async () => {
    await expectDocumented(base, PLUGINS)
  })

  test('session counter persists across requests', async () => {
    const first = await fetch(`${base}/session/counter`)
    const cookie = cookiesOf(first)
    expect((await json(first)).data.views).toBe(1)
    expect((await json(await fetch(`${base}/session/counter`, { headers: { cookie } }))).data.views).toBe(2)
  })

  test('jwt login, /me and role-guarded /admin', async () => {
    const login = async (username: string): Promise<string> => {
      const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'secret' }) })
      expect(response.status).toBe(200)
      return String((await json(response)).data.token)
    }
    const admin = await login('admin')
    const user = await login('ana')
    expect((await fetch(`${base}/me`)).status).toBe(401)
    expect((await json(await fetch(`${base}/me`, { headers: { authorization: `Bearer ${user}` } }))).data.sub).toBe('ana')
    expect((await fetch(`${base}/admin`, { headers: { authorization: `Bearer ${user}` } })).status).toBe(403)
    expect((await fetch(`${base}/admin`, { headers: { authorization: `Bearer ${admin}` } })).status).toBe(200)
  })

  test('csrf token + protected POST', async () => {
    expect((await fetch(`${base}/csrf/submit`, { method: 'POST', headers: { origin: base } })).status).toBe(403)
    const issued = await fetch(`${base}/csrf/token`)
    const cookie = cookiesOf(issued)
    const token = String((await json(issued)).data.csrfToken)
    const ok = await fetch(`${base}/csrf/submit`, { method: 'POST', headers: { cookie, origin: base, 'x-csrf-token': token } })
    expect(ok.status).toBe(200)
  })

  test('multipart upload (with the csrf token)', async () => {
    const issued = await fetch(`${base}/csrf/token`)
    const cookie = cookiesOf(issued)
    const token = String((await json(issued)).data.csrfToken)
    const form = new FormData()
    form.append('avatar', new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' }))
    const response = await fetch(`${base}/upload`, { method: 'POST', body: form, headers: { cookie, origin: base, 'x-csrf-token': token } })
    const body = await response.text()
    expect({ status: response.status, body }).toMatchObject({ status: 200 })
    expect(JSON.parse(body).data).toEqual({ filename: 'a.png', mimeType: 'image/png', size: 4 })
  })

  test('http-proxy forwards to the upstream', async () => {
    const response = await fetch(`${base}/proxy/example`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ upstream: true, path: '/' })
    expect(await (await fetch(`${base}/upstream/x`)).json()).toMatchObject({ upstream: true })
  })

  test('cookies, cors override and rate-limit override', async () => {
    const set = await fetch(`${base}/cookies/set`)
    const cookie = cookiesOf(set)
    expect((await json(await fetch(`${base}/cookies/read`, { headers: { cookie } }))).data.greeting).toBe('hello')
    expect((await fetch(`${base}/public`, { headers: { origin: 'https://elsewhere.test' } })).headers.get('access-control-allow-origin')).toBe('*')
    const statuses: number[] = []
    for (let index = 0; index < 4; index++) statuses.push((await fetch(`${base}/limited`)).status)
    expect(statuses).toEqual([200, 200, 200, 429])
  })

  test('websocket echo', async () => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/ws/echo/lobby`)
    const messages: unknown[] = []
    const done = new Promise<void>((resolveDone, reject) => {
      socket.onmessage = (event) => {
        messages.push(JSON.parse(String(event.data)))
        if (messages.length === 1) socket.send(JSON.stringify({ text: 'hi' }))
        if (messages.length === 2) resolveDone()
      }
      socket.onerror = () => reject(new Error(`websocket error\n${app.logs}`))
    })
    await done
    socket.close()
    expect(messages[0]).toEqual({ joined: 'lobby' })
    expect(messages[1]).toEqual({ echo: { text: 'hi' } })
  })
})

describe('generated app boots in controller mode (no fs, many plugins)', () => {
  const PLUGINS = ['cors', 'helmet', 'cookie', 'session', 'jwt', 'auth', 'rate-limit', 'openapi', 'multipart', 'compression']
  const app = new BootedApp()

  beforeAll(async () => {
    await app.start('boot-plain', PLUGINS, '/health')
  }, 30_000)

  afterAll(() => app.stop())

  test('routes registered through chained .controller() answer', async () => {
    const entry = await readFile(join(root, 'boot-plain/src/index.ts'), 'utf-8')
    expect(entry).toContain('\n  .controller(')
    expect(entry).not.toContain('TS2589')
    const { base } = app
    expect((await json(await fetch(`${base}/`))).message).toBe('Hello from AsterFlow!')
    const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'x' }) })
    const token = String((await json(login)).data.token)
    expect((await fetch(`${base}/admin`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200)
    const first = await fetch(`${base}/session/counter`)
    expect((await json(first)).data.views).toBe(1)
    expect((await json(await fetch(`${base}/session/counter`, { headers: { cookie: cookiesOf(first) } }))).data.views).toBe(2)
    expect((await fetch(`${base}/pets`)).status).toBe(200)
    const form = new FormData()
    form.append('avatar', new File([new Uint8Array([1, 2, 3])], 'b.jpg', { type: 'image/jpeg' }))
    expect((await json(await fetch(`${base}/upload`, { method: 'POST', body: form }))).data.size).toBe(3)
  })

  test('/openapi.json documents every example route at the same URLs', async () => {
    await expectDocumented(app.base, PLUGINS)
  })
})

describe.each(['node', 'express', 'fastify'])('generated %s app, bundled and started with its own script', (adapter) => {
  const app = new BootedApp()

  beforeAll(async () => {
    await app.start(`boot-${adapter}`, ['cors', 'cookie', 'jwt', 'multipart'], '/', {}, adapter)
  }, 30_000)

  afterAll(() => app.stop())

  test('runs on Node and answers its example routes', async () => {
    const { scripts } = JSON.parse(await readFile(join(root, `boot-${adapter}/package.json`), 'utf-8')) as { scripts: { start: string } }
    expect(scripts.start).toBe('node dist/index.mjs')
    const set = await fetch(`${app.base}/cookies/set`)
    expect((await json(await fetch(`${app.base}/cookies/read`, { headers: { cookie: cookiesOf(set) } }))).data.greeting).toBe('hello')
    expect((await fetch(`${app.base}/public`)).status).toBe(200)
  })

  test('the dev script runs the sources on Node', async () => {
    const dir = join(root, `boot-${adapter}`)
    const { scripts } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')) as { scripts: { dev: string } }
    const [command, ...args] = scripts.dev.split(' ')
    const port = freePort()
    const proc = Bun.spawn([join(REPO, 'node_modules/.bin', command!), ...args], { cwd: dir, env: { ...process.env, PORT: String(port) }, stdout: 'pipe', stderr: 'pipe' })
    try {
      let status = 0
      for (let attempt = 0; attempt < 150 && status !== 200; attempt++) {
        status = await fetch(`http://127.0.0.1:${port}/`).then((response) => response.status, () => 0)
        if (status !== 200) await Bun.sleep(100)
      }
      expect(status).toBe(200)
    } finally {
      proc.kill()
      await proc.exited
    }
  }, 30_000)

  test('JSON bodies reach the handlers without a body parser', async () => {
    const login = await fetch(`${app.base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ana', password: 'secret' }) })
    expect(login.status).toBe(200)
    const token = String((await json(login)).data.token)
    expect((await json(await fetch(`${app.base}/me`, { headers: { authorization: `Bearer ${token}` } }))).data.sub).toBe('ana')
  })

  test('uploads', async () => {
    const form = new FormData()
    form.append('avatar', new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' }))
    expect((await json(await fetch(`${app.base}/upload`, { method: 'POST', body: form }))).data.size).toBe(4)
  })
})

describe('only the declared packages are needed', () => {
  test.each(['node', 'express', 'fastify'])('a %s project typechecks without anything else installed', async (adapter) => {
    const isolated = await mkdtemp(join(tmpdir(), 'asterflow-cli-declared-'))
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      const dir = join(isolated, 'app')
      await runInit({ directory: dir, name: 'demo-app', adapter, plugins: 'cors', install: false, git: false, yes: true, packageManager: 'npm' })
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')) as { dependencies: Record<string, string>, devDependencies: Record<string, string> }
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        const installed = join(REPO, 'node_modules', name)
        if (name.startsWith('@asterflow/') || name === 'asterflow' || !existsSync(installed)) continue
        await mkdir(dirname(join(dir, 'node_modules', name)), { recursive: true })
        await symlink(installed, join(dir, 'node_modules', name), 'dir')
      }
      const tsconfig = JSON.parse(await readFile(join(dir, 'tsconfig.json'), 'utf-8')) as { compilerOptions: Record<string, unknown> }
      tsconfig.compilerOptions.paths = PATHS
      await writeFile(join(dir, 'tsconfig.json'), JSON.stringify(tsconfig))
      const tsc = Bun.spawnSync([join(REPO, 'node_modules/.bin/tsc'), '--noEmit', '-p', dir], { cwd: dir })
      expect(tsc.stdout.toString().split('\n').filter((line) => line.startsWith('src/'))).toEqual([])
    } finally {
      out.mockRestore()
      await rm(isolated, { recursive: true, force: true })
    }
  }, 120_000)
})
