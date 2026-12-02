import { AsterFlow } from 'asterflow'
import { Method, type AnyRouter } from '@asterflow/router'
import { FsRoutes, fsRoutingPlugin, type GenerateRouteManifestOptions } from '@asterflow/fs'
import { multipartPlugin } from '@asterflow/multipart'
import { describe, expect, test } from 'tstyche'

describe('fs routing types', () => {
  test('path helpers return strings and booleans', () => {
    expect(FsRoutes.pathToUrl('/routes/users/$id.ts', '/routes')).type.toBe<string>()
    expect(FsRoutes.hasDefaultExport('export default {}')).type.toBe<boolean>()
  })

  test('filesystem APIs return promises', () => {
    expect(FsRoutes.generateManifest({ routesDir: '/routes', outFile: '/out.ts' })).type.toBe<Promise<void>>()
    expect(FsRoutes.listFilesRecursively('/routes')).type.toBe<Promise<string[]>>()
    expect(FsRoutes.listFiles('/routes')).type.toBe<Promise<string[]>>()
    expect(FsRoutes.load('/routes')).type.toBe<Promise<unknown[]>>()
  })

  test('plugin extension adds registerRoutes to AsterFlow', () => {
    const app = new AsterFlow().use(fsRoutingPlugin)

    expect(app.registerRoutes).type.toBeCallableWith([])
  })
})

describe('global route registry', () => {
  test('globalThis route array is typed', () => {
    expect(globalThis.__ASTERFLOW_ROUTES__).type.toBe<readonly AnyRouter[] | undefined>()
  })
})

describe('file-routing route style', () => {
  const route = new Method().type(Method.POST).handler(({ response }) => response.success({ ok: true }))

  test('builder hides internal properties', () => {
    expect(route).type.not.toHaveProperty('path')
    expect(route).type.not.toHaveProperty('mount')
    expect(route).type.not.toHaveProperty('extensions')
  })

  test('builder operations stay visible on a file route', () => {
    const builder = new Method().type(Method.POST)
    expect(builder).type.toHaveProperty('handler')
    expect(builder).type.toHaveProperty('use')
    expect(builder).type.toHaveProperty('schema')
  })

  test('plugin route extensions appear once the plugin is registered', () => {
    new AsterFlow().use(multipartPlugin)
    expect(new Method().type(Method.POST)).type.toHaveProperty('multipart')
  })

  test('route is accepted by the manifest type and registerRoutes', () => {
    const routes = [route] as const
    expect(routes).type.toBeAssignableTo<readonly AnyRouter[]>()
    expect(new AsterFlow().use(fsRoutingPlugin).registerRoutes).type.toBeCallableWith(routes)
  })
})

describe('public config types', () => {
  test('GenerateRouteManifestOptions is exported', () => {
    expect<GenerateRouteManifestOptions>().type.toBeAssignableFrom({ routesDir: '/r', outFile: '/o.ts' })
    expect<GenerateRouteManifestOptions>().type.not.toBeAssignableFrom({ routesDir: '/r' })
  })

  test('fsRoutingPlugin config rejects unknown keys', () => {
    expect(new AsterFlow().use).type.toBeCallableWith(fsRoutingPlugin, { path: './routes' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(fsRoutingPlugin, { unknown: true })
  })

  test('FsRoutes groups the helpers', () => {
    expect(FsRoutes.load('/routes')).type.toBe<Promise<unknown[]>>()
    expect(FsRoutes.pathToUrl('/routes/a.ts', '/routes')).type.toBe<string>()
    expect(FsRoutes.generateManifest).type.toBeCallableWith({ routesDir: '/r', outFile: '/o.ts' })
    expect(FsRoutes.listFiles('/r')).type.toBe<Promise<string[]>>()
    expect(FsRoutes.hasDefaultExport('')).type.toBe<boolean>()
  })

  test('FsRoutes.isRoute narrows to AnyRouter', () => {
    const value: unknown = null
    if (FsRoutes.isRoute(value)) expect(value).type.toBe<AnyRouter>()
  })
})
