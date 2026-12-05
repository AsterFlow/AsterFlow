import { describe, expect, test } from 'bun:test'
import { joinRoutePath, stripRouteGroups } from '../../../packages/router/src/utils/path'

describe('stripRouteGroups', () => {
  test('removes group segments', () => {
    expect(stripRouteGroups('/(protected)/users/(admin)')).toBe('/users')
  })

  test('returns the path unchanged without groups', () => {
    expect(stripRouteGroups('/users/me')).toBe('/users/me')
  })
})

describe('joinRoutePath', () => {
  test('joins prefix and subpath', () => {
    expect(joinRoutePath('/users', 'me')).toBe('/users/me')
    expect(joinRoutePath('/users', '/me')).toBe('/users/me')
    expect(joinRoutePath('', 'users')).toBe('/users')
  })

  test('normalizes empty and trailing slashes', () => {
    expect(joinRoutePath('', '')).toBe('/')
    expect(joinRoutePath('/', 'users')).toBe('/users')
    expect(joinRoutePath('/users/', '')).toBe('/users')
  })

  test('ignores route groups', () => {
    expect(joinRoutePath('/(app)', 'me')).toBe('/me')
    expect(joinRoutePath('/users', '(admin)/me')).toBe('/users/me')
  })
})
