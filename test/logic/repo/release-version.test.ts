import { describe, expect, test } from 'bun:test'
import { ReleaseVersion, type Bump, type PrereleaseId } from '../../../scripts/release/ReleaseVersion'

describe('ReleaseVersion.next', () => {
  test.each<[string, Bump, PrereleaseId | undefined, string]>([
    ['2.2.0', 'premajor', 'beta', '3.0.0-beta.0'],
    ['2.2.0', 'premajor', undefined, '3.0.0-beta.0'],
    ['3.0.0-beta.0', 'prerelease', undefined, '3.0.0-beta.1'],
    ['3.0.0-beta.4', 'prerelease', 'rc', '3.0.0-rc.0'],
    ['3.0.0-rc.0', 'prerelease', undefined, '3.0.0-rc.1'],
    ['3.0.0-rc.1', 'major', undefined, '3.0.0'],
    ['3.0.0', 'patch', undefined, '3.0.1'],
    ['3.0.0-beta.0', 'none', undefined, '3.0.0-beta.0']
  ])('%s + %s %s = %s', (current, bump, preid, expected) => {
    expect(ReleaseVersion.next(current, bump, preid)).toBe(expected)
  })

  test('refuses to go back from rc to beta, and a prerelease of a final version', () => {
    expect(() => ReleaseVersion.next('3.0.0-rc.0', 'prerelease', 'beta')).toThrow('not higher')
    expect(() => ReleaseVersion.next('3.0.0', 'prerelease', 'beta')).toThrow('not a prerelease')
    expect(() => ReleaseVersion.next('3', 'patch')).toThrow('not a valid SemVer')
  })
})

describe('ReleaseVersion.distTag', () => {
  test('follows the version', () => {
    expect(ReleaseVersion.distTag('3.0.0-beta.0')).toBe('next')
    expect(ReleaseVersion.distTag('3.0.0-rc.2')).toBe('next')
    expect(ReleaseVersion.distTag('3.0.0')).toBe('latest')
    expect(ReleaseVersion.distTag('2.2.1', 'previous')).toBe('previous')
  })

  test('never gives latest to a prerelease', () => {
    expect(() => ReleaseVersion.distTag('3.0.0-beta.0', 'latest')).toThrow('cannot be published as "latest"')
    expect(ReleaseVersion.distTag('3.0.0-canary.1', 'canary')).toBe('canary')
  })
})
