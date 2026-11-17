import { AsterFlow } from 'asterflow'
import type { AnyRouter } from '@asterflow/router'
import {
  fsRoutingPlugin,
  generateRouteManifest,
  getFilesRecursively,
  hasDefaultExport,
  loadRoutesFromDir,
  listRouteFiles,
  transformPathToUrl
} from '@asterflow/fs'
import { describe, expect, test } from 'tstyche'

describe('fs routing types', () => {
  test('path helpers return strings and booleans', () => {
    expect(transformPathToUrl('/routes/users/$id.ts', '/routes')).type.toBe<string>()
    expect(hasDefaultExport('export default {}')).type.toBe<boolean>()
  })

  test('filesystem APIs return promises', () => {
    expect(generateRouteManifest({ routesDir: '/routes', outFile: '/out.ts' })).type.toBe<Promise<void>>()
    expect(getFilesRecursively('/routes')).type.toBe<Promise<string[]>>()
    expect(listRouteFiles('/routes')).type.toBe<Promise<string[]>>()
    expect(loadRoutesFromDir('/routes')).type.toBe<Promise<unknown[]>>()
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
