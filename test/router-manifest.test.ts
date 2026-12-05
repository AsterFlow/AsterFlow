import { describe, expect, test } from 'bun:test'
import pluginManifest from '../packages/plugin/package.json'
import routerManifest from '../packages/router/package.json'
import kfgManifest from '../plugins/kfg/package.json'

interface Manifest {
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

describe.each([['router', routerManifest as Manifest], ['plugin', pluginManifest as Manifest]])('@asterflow/%s manifest', (_name, manifest) => {
  test('an install pulls no peer besides the framework', () => {
    const required = Object.keys(manifest.peerDependencies ?? {}).filter((name) => !manifest.peerDependenciesMeta?.[name]?.optional)
    expect(required).toEqual(['asterflow'])
  })

  test('the types name declared packages', () => {
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(expect.arrayContaining(['@asterflow/adapter', '@asterflow/request', '@asterflow/response']))
  })
})

test('the router depends on no schema library; kfg is a peer of @asterflow/kfg', () => {
  const peers = Object.keys((routerManifest as Manifest).peerDependencies ?? {})
  expect(peers).not.toContain('zod')
  expect(peers).not.toContain('kfg')
  expect(Bun.semver.satisfies('1.8.0', (kfgManifest as Manifest).peerDependencies!.kfg!)).toBe(true)
})
