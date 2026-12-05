import { Method } from '@asterflow/router'
import {
  ApiKeyStrategy,
  AuthGuard,
  AuthMiddleware,
  AuthResult,
  AuthTokenSource,
  BearerStrategy,
  type AuthTokenReader,
  type AuthDefaultUser,
  type AuthInfo,
  type AuthAmbientUser,
  type AuthRegister,
  type AuthResolveAmbientUser,
  type AuthResolveUser,
  type AuthRouteOptions,
  type AuthUser,
  type InferAuthRequestFragment
} from '@asterflow/auth'
import { JWT } from '@asterflow/jwt'
import { describe, expect, test } from 'tstyche'

type User = { id: string, role: 'admin' | 'user' }

describe('auth types', () => {
  test('user registry', () => {
    expect<AuthUser>().type.toBe<AuthDefaultUser>()
    expect<AuthResolveUser<{ user: User }>>().type.toBe<User>()
    expect<AuthResolveUser<{ user: string }>>().type.toBe<AuthDefaultUser>()
    // The `declare module '@asterflow/auth' { interface AuthRegister { user } }` path goes through these resolvers;
    // the real augmentation is tested in isolation in test/logic/plugins/auth/register.test.ts (here it would leak into the whole program).
    expect<AuthUser>().type.toBe<AuthResolveUser<AuthRegister>>()
    expect<AuthAmbientUser>().type.toBe<AuthResolveAmbientUser<AuthRegister>>()
    expect<AuthAmbientUser>().type.toBe<unknown>()
    expect<AuthResolveAmbientUser<{ user: User }>>().type.toBe<User>()
    expect<InferAuthRequestFragment<User, { optional: true }>>().type.toBe<{ user: User | undefined, auth: AuthInfo | undefined }>()
    expect<InferAuthRequestFragment<User, {}>>().type.toBe<{ user: User, auth: AuthInfo }>()
  })

  test('.auth() makes request.user required', () => {
    new Method({ path: '/me' }).auth().handler(({ request, response }) => {
      expect(request.user).type.toBe<AuthDefaultUser>()
      expect(request.auth).type.toBe<AuthInfo>()
      return response.success({})
    })
  })

  test('.auth<User>() narrows the user and authorize()', () => {
    new Method({ path: '/me' })
      .auth<User>({
        roles: ['admin'],
        authorize: (user) => {
          expect(user).type.toBe<User>()
          return user.role === 'admin'
        }
      })
      .handler(({ request, response }) => {
        expect(request.user.role).type.toBe<'admin' | 'user'>()
        return response.success({})
      })
  })

  test('optional: true keeps it optional', () => {
    new Method({ path: '/me' }).auth<User>({ optional: true }).handler(({ request, response }) => {
      expect(request.user).type.toBe<User | undefined>()
      return response.success({})
    })
  })

  test('a non-literal boolean falls back to optional', () => {
    const optional = Math.random() > 0.5
    new Method({ path: '/me' }).auth<User>({ optional }).handler(({ request, response }) => {
      expect(request.user).type.toBe<User | undefined>()
      return response.success({})
    })
  })

  test('.auth disappears after .handler()', () => {
    const route = new Method({ path: '/me' }).handler(({ response }) => response.success({}))
    expect(route).type.not.toHaveProperty('auth')
  })

  test('builder surface exposes .auth() and hides internals', () => {
    const builder = new Method().type(Method.GET)
    expect(builder).type.toHaveProperty('auth')
    const guarded = builder.auth({})
    expect(guarded).type.not.toHaveProperty('extensions')
    expect(guarded).type.not.toHaveProperty('middlewares')
    expect(guarded).type.not.toHaveProperty('path')
    expect(guarded).type.not.toHaveProperty('getHandler')
    expect(guarded).type.not.toHaveProperty('getSchema')
    expect(guarded).type.not.toHaveProperty('mount')
  })

  test('wrong option types are rejected', () => {
    expect(new Method({ path: '/x' }).auth).type.not.toBeCallableWith({ roles: 'admin' })
    expect(new Method({ path: '/x' }).auth).type.not.toBeCallableWith({ strategies: [1] })
    expect<AuthRouteOptions<User>>().type.not.toBeAssignableFrom({ authorize: (user: number) => user > 0 })
  })

  test('app.auth accepts the request of a handler', () => {
    const guard = new AuthGuard()
    new Method({ path: '/x' }).handler(async ({ request, response }) => {
      expect(guard.authenticate).type.toBeCallableWith(request, { strategies: ['apiKey'] })
      return response.success({})
    })
    new Method({ path: '/y' }).auth<User>().handler(({ request, response }) => {
      expect(guard.authenticate).type.toBeCallableWith(request)
      return response.success({})
    })
  })

  test('strategies and middleware', () => {
    const bearer = new BearerStrategy({ jwt: new JWT<{ sub: string }>({ secret: 'x' }), toUser: (payload) => ({ id: payload.sub }) })
    expect(bearer).type.toBe<BearerStrategy<{ sub: string }, { id: string }>>()
    expect(new ApiKeyStrategy<User>({ keys: { k: { id: '1', role: 'user' } } })).type.toBe<ApiKeyStrategy<User>>()
    expect(AuthResult.success<User>).type.toBeCallableWith({ id: '1', role: 'admin' })
    expect(new AuthMiddleware<User>([bearer]).onRun).type.not.toBe<never>()
    expect(AuthResult.skip()).type.toBe<{ status: 'skip' }>()
    expect(AuthResult.fail).type.not.toBeCallableWith('NOPE')
    expect(AuthTokenSource.authorization()).type.toBe<AuthTokenReader>()
    expect(AuthTokenSource.cookie).type.toBeCallableWith('sid', {})
    expect(AuthTokenSource.header).type.not.toBeCallableWith(1)
    expect(new ApiKeyStrategy<User>({ keys: {}, sources: [AuthTokenSource.header('x'), (request) => request.getHeaders().k] })).type.toBe<ApiKeyStrategy<User>>()
    // Without toUser, User is the payload; a different explicit User requires toUser.
    expect(new BearerStrategy({ jwt: new JWT<{ sub: string }>({ secret: 'x' }) })).type.toBe<BearerStrategy<{ sub: string }, { sub: string }>>()
    expect(BearerStrategy<{ sub: string }, User>).type.not.toBeConstructableWith({ jwt: new JWT<{ sub: string }>({ secret: 'x' }) })
    expect(BearerStrategy<{ sub: string }, User>).type.toBeConstructableWith({ jwt: new JWT<{ sub: string }>({ secret: 'x' }), toUser: (p: { sub: string }) => ({ id: p.sub, role: 'user' as const }) })
  })
})
