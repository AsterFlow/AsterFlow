import { describe, expect, test } from 'bun:test'
import pluginManifest from '../../../packages/plugin/package.json'
import routerManifest from '../../../packages/router/package.json'
import coreManifest from '../../../core/package.json'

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
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(expect.arrayContaining(['@asterflow/request', '@asterflow/response']))
  })
})

test.each([['router', routerManifest as Manifest, ['typebox']], ['framework', coreManifest as Manifest, ['typebox', 'zod']]])('the %s has optional schema peers', (_name, manifest, peers) => {
  const schemas = Object.keys(manifest.peerDependencies ?? {}).filter((name) => name !== 'asterflow').sort()
  expect(schemas).toEqual(peers)
  expect(schemas.every((name) => manifest.peerDependenciesMeta?.[name]?.optional === true)).toBe(true)
})
