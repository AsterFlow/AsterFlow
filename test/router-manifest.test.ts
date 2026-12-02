import { describe, expect, test } from 'bun:test'
import pluginManifest from '../packages/plugin/package.json'
import routerManifest from '../packages/router/package.json'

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

test('both zod majors and kfg are accepted', () => {
  const { zod, kfg } = (routerManifest as Manifest).peerDependencies!
  expect(['3.25.67', '3.25.76', '4.0.0', '4.6.7'].map((version) => Bun.semver.satisfies(version, zod!))).toEqual([true, true, true, true])
  expect(Bun.semver.satisfies('1.8.0', kfg!)).toBe(true)
})
