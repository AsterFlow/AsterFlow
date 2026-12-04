import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateRouteManifest, hasDefaultExport } from '../plugins/fs/src/utils/codegen'
import { transformPathToUrl } from '../plugins/fs/src/utils/format'
import { getFilesRecursively } from '../plugins/fs/src/utils/glob'
import { loadRoutesFromDir } from '../plugins/fs/src/utils/loader'
import { FsRoutes, fsRoutingPlugin } from '../plugins/fs/src/index'
import { AsterFlow } from '../core/src/index'
import { Method, RouteInspector, Router } from '../packages/router/src/index'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'asterflow-fs-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('format', () => {
  test('transforms route files into URLs', () => {
    expect(transformPathToUrl('/routes/index.ts', '/routes')).toBe('/')
    expect(transformPathToUrl('/routes/users/index.ts', '/routes')).toBe('/users')
    expect(transformPathToUrl('/routes/users/$id.ts', '/routes')).toBe('/users/:id')
    expect(transformPathToUrl('/routes/(protected)/users.ts', '/routes')).toBe('/users')
    for (const extension of ['ts', 'tsx', 'js', 'jsx']) expect(transformPathToUrl(`/routes/page.${extension}`, '/routes')).toBe('/page')
  })

  test('encodes static names like the requests that ask for them', () => {
    expect(transformPathToUrl('/routes/café/my page/$id.ts', '/routes')).toBe('/caf%C3%A9/my%20page/:id')
    expect(transformPathToUrl('/routes/50%/[...rest].ts', '/routes')).toBe('/50%25/[...rest]')
  })
})

describe('glob', () => {
  test('lists nested files recursively', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'nested'), { recursive: true })
    await writeFile(join(dir, 'a.ts'), '')
    await writeFile(join(dir, 'nested', 'b.ts'), '')

    const files = await getFilesRecursively(dir)
    expect(files).toHaveLength(2)
    expect(files.some((file) => file.endsWith('a.ts'))).toBe(true)
    expect(files.some((file) => file.endsWith('b.ts'))).toBe(true)
  })
})

describe('codegen', () => {
  test('detects default exports', () => {
    expect(hasDefaultExport('export default {}')).toBe(true)
    expect(hasDefaultExport('export { x as default }')).toBe(true)
    expect(hasDefaultExport('export const x = 1')).toBe(false)
  })

  test.each([
    'export{default}from "x"',
    'export { a as default, b }',
    'export { a, b as default }',
    'export * as default from "x"',
    '/** docs */export default a',
    'const s = /[\'"`/]/\nexport default s',
    'const text = `a${`x${{ a: 1 }.a}`}`;export default text',
    'const ratio = a / 2 // "\nexport default ratio',
    'const quote = "\\""\nexport default quote',
    'if (a) /`/.test(b)\nexport default x',
    'if (a) /`/.test(b)\nconst half = (a + 1) / 2\nexport default x'
  ])('finds the default export in %j', (source) => {
    expect(hasDefaultExport(source)).toBe(true)
  })

  test.each([
    '// no export default here\nexport const a = 1',
    '/* export default x */',
    '/* export default never closed',
    'export const text = "export default x"',
    'export const text = `export default ${1} export default`',
    'export const pattern = /export default/',
    'export default interface Options {}',
    'export type { Options as default }',
    'export { type Options as default }',
    'export { a as defaultValue, defaultValue }',
    'export { default as route } from "./route"',
    'export const text = `export default',
    'export const text = "export default'
  ])('ignores %j', (source) => {
    expect(hasDefaultExport(source)).toBe(false)
  })

  test('generates a manifest with imports, assignments and skipped files', async () => {
    const dir = await tempDir()
    const routes = join(dir, 'routes')
    await mkdir(join(routes, '(protected)', 'users'), { recursive: true })
    await writeFile(join(routes, 'index.ts'), 'export default { path: undefined }')
    await writeFile(join(routes, 'router.ts'), 'export default new Router({ use: [] })')
    await writeFile(join(routes, 'explicit.ts'), 'export default new Router({ path: \'/x\' })')
    await writeFile(join(routes, 'helper.ts'), 'export const helper = 1')
    await writeFile(join(routes, 'types.d.ts'), 'export default {}')
    await writeFile(join(routes, '(protected)', 'users', '$id.ts'), 'export default { path: undefined }')

    const outFile = join(dir, 'routes.gen.ts')
    const warn = spyOn(console, 'warn').mockImplementation(() => {})

    await generateRouteManifest({ routesDir: routes, outFile })
    const source = await readFile(outFile, 'utf-8')

    expect(source).toContain('const routes = [')
    expect(source).toContain('globalThis.__ASTERFLOW_ROUTES__ = routes')
    expect(source).toContain('RouteInspector.mount(Route0, "/users/:id")')
    expect(source).toContain('RouteInspector.mount(Route1, "/explicit")')
    expect(source).toContain('RouteInspector.mount(Route2, "/")')
    expect(source).toContain('RouteInspector.mount(Route3, "/router")')
    expect(source).not.toContain('helper')
    expect(source).toContain('/users/:id')
    expect(warn).toHaveBeenCalled()
  })
})

describe('loader', () => {
  test('mounts paths and prefixes from the file location', async () => {
    const dir = await tempDir()
    const router = JSON.stringify(join(import.meta.dir, '../packages/router/src/index'))
    await writeFile(join(dir, 'method.ts'), `import { Method } from ${router}\nexport default new Method()`)
    await writeFile(join(dir, 'group.ts'), `import { Router } from ${router}\nexport default new Router()`)
    await writeFile(join(dir, 'plain.ts'), 'export default { invalid: true }')
    await writeFile(join(dir, 'skip.ts'), 'export default null')

    const [group, method, plain] = await loadRoutesFromDir(dir)
    expect(group).toBeInstanceOf(Router)
    expect(group instanceof Router && RouteInspector.inspect(group).prefix).toBe('/group')
    expect(method instanceof Method && RouteInspector.inspect(method).path).toBe('/method')
    expect(plain).toEqual({ invalid: true })
  })
})

describe('fs plugin', () => {
  function makeApp() {
    const app = new AsterFlow().use(fsRoutingPlugin)
    const resolved = fsRoutingPlugin.build({ logger: app.logger.child('fs-routing') })
    const definition = resolved.hooks.beforeInitialize[0]
    /** Runs the plugin `beforeInitialize` hook with an overridden context. */
    function hook(context: typeof resolved.context) {
      return definition?.handler({ instance: app, plugin: resolved, context, logger: resolved.logger, state: resolved.state })
    }
    return { app, hook, context: resolved.context }
  }

  test('registerRoutes registers Methods, expands Routers and warns on invalid entries', () => {
    const { app } = makeApp()
    const group = new Router({ path: '/group' })
    const child = group.path('users').handler(({ response }) => response.success({ ok: true }))
    const alone = new Method({ path: '/alone' }).handler(({ response }) => response.success({ ok: true }))
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    spyOn(console, 'log').mockImplementation(() => {})

    // The file of a group child exports the same route the router already has.
    app.registerRoutes([child, group, alone, { invalid: true }])

    expect(app.routes.list().map((entry) => entry.path)).toEqual(['/group/users', '/alone'])
    expect(app.routes.find('get', '/group/users')).toBeDefined()
    expect(warn).toHaveBeenCalled()
  })

  test('beforeInitialize registers the static manifest routes', async () => {
    const { app, hook, context } = makeApp()
    const route = new Method({ path: '/x' }).handler(({ response }) => response.success({ ok: true }))

    globalThis.__ASTERFLOW_ROUTES__ = [route]
    await hook(context)
    delete globalThis.__ASTERFLOW_ROUTES__

    expect(app.routes.find('get', '/x')).toBeDefined()
    expect(app.routes.find('get', '/missing')).toBeUndefined()
  })

  test('an app without path, routes or manifest does not start; an empty list does', async () => {
    const error = spyOn(console, 'error').mockImplementation(() => {})
    const start = new AsterFlow().use(fsRoutingPlugin).listen({ port: 0 })
    await expect(start).rejects.toThrow(/import '\.\/routes\.gen'/)
    error.mockRestore()
    const empty = new AsterFlow().use(fsRoutingPlugin, { routes: [] })
    await empty.listen({ port: 0 })
    await empty.close()
  })

  test('a file name that is not ASCII answers', async () => {
    const dir = await tempDir()
    const router = JSON.stringify(join(import.meta.dir, '../packages/router/src/index'))
    await writeFile(join(dir, 'café olé.ts'), `import { Method } from ${router}\nexport default new Method().handler(({ response }) => response.success({ ok: true }))`)
    const app = new AsterFlow().use(fsRoutingPlugin, { path: dir })
    await app.listen({ port: 0 })
    try {
      const { port } = (app.driver.server as Server).address() as AddressInfo
      expect((await fetch(`http://127.0.0.1:${port}/café olé`)).status).toBe(200)
    } finally {
      await app.close()
    }
  })

  test('beforeInitialize loads from `path` (warning when `routes` is also given) and mounts path-less routes', async () => {
    const { app, hook, context } = makeApp()
    const dir = await tempDir()
    const router = JSON.stringify(join(import.meta.dir, '../packages/router/src/index'))
    await mkdir(join(dir, 'users'))
    await writeFile(
      join(dir, 'users', '$id.ts'),
      `import { Method } from ${router}\nexport default new Method().type(Method.POST).handler(({ response }) => response.success({ ok: true }))`
    )
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    spyOn(console, 'log').mockImplementation(() => {})

    await hook({ ...context, path: dir, routes: [] })

    expect(warn).toHaveBeenCalled()
    expect(app.routes.find('post', '/users/1')).toBeDefined()
  })

  test('a generated manifest mounts routes and tolerates non-route default exports', async () => {
    const dir = await tempDir()
    const routes = join(dir, 'routes')
    const router = JSON.stringify(join(import.meta.dir, '../packages/router/src/index'))
    await mkdir(routes)
    // The manifest imports `RouteInspector` from `@asterflow/router` (a dependency of fs in real projects).
    // Here a local package re-exports `src` (same `Method` instance as the tests).
    const pkg = join(dir, 'node_modules', '@asterflow', 'router')
    await mkdir(pkg, { recursive: true })
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: '@asterflow/router', type: 'module', main: 'index.ts' }))
    await writeFile(join(pkg, 'index.ts'), `export * from ${router}\n`)
    await writeFile(join(routes, 'hello.ts'), `import { Method } from ${router}\nexport default new Method()`)
    await writeFile(join(routes, 'plain.ts'), 'export default { invalid: true }')
    await writeFile(join(routes, 'we\'ird name.ts'), 'export default 1')
    const outFile = join(dir, 'routes.gen.ts')

    await generateRouteManifest({ routesDir: routes, outFile })
    const { default: manifest } = await import(outFile)
    delete globalThis.__ASTERFLOW_ROUTES__

    expect(manifest[0]).toBeInstanceOf(Method)
    expect(RouteInspector.inspect(manifest[0]).path).toBe('/hello')
    expect(manifest[1]).toEqual({ invalid: true })
    expect(manifest[2]).toBe(1)
  })
})

describe('FsRoutes', () => {
  test('groups the helpers', () => {
    expect(FsRoutes.pathToUrl('/r/$id.ts', '/r')).toBe('/:id')
    expect(FsRoutes.isRoute(new Method().type(Method.GET))).toBe(true)
    expect(FsRoutes.isRoute({})).toBe(false)
  })

  test('empty manifest does not import @asterflow/router', async () => {
    const dir = await tempDir()
    const outFile = join(dir, 'out', 'routes.gen.ts')
    await mkdir(join(dir, 'none'))
    await FsRoutes.generateManifest({ routesDir: join(dir, 'none'), outFile })
    expect(await readFile(outFile, 'utf-8')).not.toContain('@asterflow/router')
  })
})
