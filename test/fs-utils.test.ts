import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateRouteManifest, hasDefaultExport } from '../plugins/fs/src/utils/codegen'
import { transformPathToUrl } from '../plugins/fs/src/utils/format'
import { getFilesRecursively } from '../plugins/fs/src/utils/glob'
import { loadRoutesFromDir } from '../plugins/fs/src/utils/loader'
import { fsRoutingPlugin } from '../plugins/fs/src/index'
import { AsterFlow } from '../core/src/index'
import { Method, Router } from '../packages/router/src/index'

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
    expect(source).toContain('Route0.mount?.("/users/:id")')
    expect(source).toContain('Route1.mount?.("/explicit")')
    expect(source).toContain('Route2.mount?.("/")')
    expect(source).toContain('Route3.mount?.("/router")')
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
    expect(group instanceof Router && group.prefix).toBe('/group')
    expect(method instanceof Method && method.path).toBe('/method')
    expect(plain).toEqual({ invalid: true })
  })
})

describe('fs plugin', () => {
  function makeApp() {
    const app = new AsterFlow().use(fsRoutingPlugin)
    const hook = fsRoutingPlugin.hooks.beforeInitialize?.[0]
    return { app, hook, context: fsRoutingPlugin.build().context }
  }

  test('registerRoutes registers Methods, expands Routers and warns on invalid entries', () => {
    const { app } = makeApp()
    const group = new Router({ path: '/group' })
    const child = group.path('users').handler(({ response }) => response.success({ ok: true }))
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    spyOn(console, 'log').mockImplementation(() => {})

    app.registerRoutes([group, child, { invalid: true }])

    expect(app.reminist.find('get', '/group/users').node).not.toBeNull()
    expect(warn).toHaveBeenCalled()
  })

  test('beforeInitialize registers the static manifest routes', async () => {
    const { app, hook, context } = makeApp()
    const route = new Method({ path: '/x' }).handler(({ response }) => response.success({ ok: true }))

    globalThis.__ASTERFLOW_ROUTES__ = [route]
    await hook?.(app, context, app.logger.child('fs-routing'))
    delete globalThis.__ASTERFLOW_ROUTES__

    expect(app.reminist.find('get', '/x').node).not.toBeNull()
    expect(app.reminist.find('get', '/missing').node).toBeNull()
  })

  test('a generated manifest mounts routes and tolerates non-route default exports', async () => {
    const dir = await tempDir()
    const routes = join(dir, 'routes')
    const router = JSON.stringify(join(import.meta.dir, '../packages/router/src/index'))
    await mkdir(routes)
    await writeFile(join(routes, 'hello.ts'), `import { Method } from ${router}\nexport default new Method()`)
    await writeFile(join(routes, 'plain.ts'), 'export default { invalid: true }')
    const outFile = join(dir, 'routes.gen.ts')

    await generateRouteManifest({ routesDir: routes, outFile })
    const { default: manifest } = await import(outFile)
    delete globalThis.__ASTERFLOW_ROUTES__

    expect(manifest[0]).toBeInstanceOf(Method)
    expect(manifest[0].path).toBe('/hello')
    expect(manifest[1]).toEqual({ invalid: true })
  })
})
