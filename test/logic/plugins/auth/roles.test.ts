import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { authPlugin, BearerStrategy } from '@asterflow/auth'
import { JWT, type JWTPayload } from '@asterflow/jwt'
import { Method } from '@asterflow/router'
import { serveApp } from '../../../helpers/serve-app'

interface User { id: string, roles?: string[] }

const jwt = new JWT({ secret: 's'.repeat(64), sign: { expiresIn: '1h' } })
const users: Record<string, User> = {
  admin: { id: 'admin', roles: ['admin'] },
  member: { id: 'member', roles: ['user'] },
  none: { id: 'none', roles: [] },
  plain: { id: 'plain' }
}

let server: Awaited<ReturnType<typeof serveApp>>
beforeAll(async () => {
  server = await serveApp('node', (app) => app
    .use(authPlugin, {
      strategies: [
        new BearerStrategy({ jwt, toUser: async (claims) => users[String(claims.sub)] }),
        new BearerStrategy({ name: 'claims', jwt })
      ],
      defaultStrategies: ['bearer']
    })
    .controller(new Method({ path: '/admin' }).auth<User>({ roles: ['admin'] }).handler(({ request, response }) => response.success({ roles: request.auth.roles })))
    .controller(new Method({ path: '/claims' }).auth({ strategies: ['claims'], roles: ['admin'] }).handler(({ request, response }) => response.success({ roles: request.auth.roles }))))
})
afterAll(() => server.close())

const status = async (path: string, claims: JWTPayload) => {
  const token = await jwt.sign(claims)
  return (await fetch(server.url + path, { headers: { authorization: `Bearer ${token}` } })).status
}

describe('roles of a bearer token', () => {
  test('come from the user that toUser() found', async () => {
    expect(await status('/admin', { sub: 'admin' })).toBe(200)
    expect(await status('/admin', { sub: 'member' })).toBe(403)
  })

  test('a demoted user does not keep the roles of an older token', async () => {
    expect(await status('/admin', { sub: 'member', roles: ['admin'] })).toBe(403)
    expect(await status('/admin', { sub: 'none', roles: ['admin'] })).toBe(403)
  })

  test('come from the claim when the user has none or there is no toUser()', async () => {
    expect(await status('/admin', { sub: 'plain', roles: ['admin'] })).toBe(200)
    expect(await status('/admin', { sub: 'plain' })).toBe(403)
    expect(await status('/claims', { sub: 'x', roles: 'user admin' })).toBe(200)
  })
})
