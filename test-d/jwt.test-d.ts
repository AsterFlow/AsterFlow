import { AsterFlow } from 'asterflow'
import { Method, RouteInspector, type RouteExtensions } from '@asterflow/router'
import { AsterResponse } from '@asterflow/response'
import {
  AuthChallenge,
  BearerToken,
  JWT,
  JWTError,
  jwtPlugin,
  type InferJWTRequestFragment,
  type JWTDurationInput,
  type JWTErrorCode,
  type JWTErrorResponseOptions,
  type JWTHeaderParameters,
  type JWTPayload,
  type JWTPublicError,
  type JWTPublicCode,
  type JWTRegisteredPayload,
  type JWTResolvePayload,
  type JWTRouteOptions
} from '@asterflow/jwt'
import { describe, expect, test } from 'tstyche'

type Claims = { sub: string, role: 'admin' | 'user' }

describe('jwt types', () => {
  test('payload registry', () => {
    expect<JWTRegisteredPayload>().type.toBe<JWTPayload>()
    expect<JWTResolvePayload<{ payload: Claims }>>().type.toBe<Claims>()
    expect<JWTResolvePayload<{}>>().type.toBe<JWTPayload>()
    expect<InferJWTRequestFragment<Claims, { optional: true }>>().type.toBe<{ jwt: Claims | undefined }>()
    // What `.jwt()` receives when the user augments `JWTRegister` with `{ payload: Claims }`.
    expect<InferJWTRequestFragment<JWTResolvePayload<{ payload: Claims }>, {}>>().type.toBe<{ jwt: Claims }>()
    expect<JWTResolvePayload<{ payload: string }>>().type.toBe<JWTPayload>()
  })

  test('.jwt() makes request.jwt required', () => {
    new Method({ path: '/me' }).jwt().handler(({ request, response }) => {
      expect(request.jwt).type.toBe<JWTPayload>()
      return response.success({})
    })
  })

  test('.jwt({ optional: true }) keeps it optional', () => {
    new Method({ path: '/me' }).jwt({ optional: true }).handler(({ request, response }) => {
      expect(request.jwt).type.toBe<JWTPayload | undefined>()
      return response.success({})
    })
  })

  test('.jwt<P>() narrows the payload and authorize()', () => {
    new Method({ path: '/me' })
      .jwt<Claims>({
        scopes: ['read'],
        authorize: (payload) => {
          expect(payload).type.toBe<Claims>()
          return payload.role === 'admin'
        }
      })
      .handler(({ request, response }) => {
        expect(request.jwt.role).type.toBe<'admin' | 'user'>()
        return response.success({})
      })
  })

  test('.jwt<P>({ optional: true }) keeps the payload optional without a second generic', () => {
    new Method({ path: '/me' }).jwt<Claims>({ optional: true }).handler(({ request, response }) => {
      expect(request.jwt).type.toBe<Claims | undefined>()
      return response.success({})
    })
    new Method({ path: '/me' }).jwt<Claims>({ optional: false }).handler(({ request, response }) => {
      expect(request.jwt).type.toBe<Claims>()
      return response.success({})
    })
  })

  test('a non-literal optional flag falls back to the safe P | undefined', () => {
    const optional = Math.random() > 0.5
    new Method({ path: '/me' }).jwt<Claims>({ optional }).handler(({ request, response }) => {
      expect(request.jwt).type.toBe<Claims | undefined>()
      return response.success({})
    })
    new Method({ path: '/me' }).jwt({ optional }).handler(({ request, response }) => {
      expect(request.jwt).type.toBe<JWTPayload | undefined>()
      return response.success({})
    })
  })

  test('routes without .jwt() see the optional ambient field, typed by the registry', () => {
    new Method({ path: '/open' }).handler(({ request, response }) => {
      expect(request.jwt).type.toBe<JWTRegisteredPayload | undefined>()
      return response.success({})
    })
  })

  test('invalid uses are rejected', () => {
    expect(new Method({ path: '/x' }).handler(({ response }) => response.success({}))).type.not.toHaveProperty('jwt')
    expect(new Method({ path: '/x' }).jwt).type.not.toBeCallableWith({ scopes: 1 })
    expect(new Method({ path: '/x' }).jwt).type.not.toBeCallableWith({ optional: 'yes' })
    expect(new Method({ path: '/x' }).jwt<Claims>).type.not.toBeCallableWith({ authorize: (payload: { other: number }) => payload.other > 0 })
    expect(JWT).type.not.toBeConstructableWith({ secret: 1 })
    expect(JWT).type.not.toBeConstructableWith({ privateKey: 1, algorithm: 'ES256' })
    expect(JWT).type.not.toBeConstructableWith({ algorithm: 'none' })
    expect<JWTDurationInput>().type.not.toBeAssignableFrom('10 years')
    // TypeScript's `${number}` also accepts '15 m', ' 1h', '1e3s' and '0x10s'; the runtime rejects them (PAYLOAD_INVALID).
    expect<JWTDurationInput>().type.toBeAssignableFrom('1.5h')
    expect(JWTError).type.not.toBeConstructableWith('x', 'NOPE')
  })

  test('app.jwt and the JWT API', () => {
    const app = new AsterFlow().use(jwtPlugin, { secret: 'x'.repeat(32), realm: 'api' })
    expect(app.jwt).type.toBe<JWT>()
    expect(app.jwt.sign({ sub: 'a' })).type.toBe<Promise<string>>()
    expect(app.jwt.verify('t')).type.toBe<Promise<{ payload: JWTPayload, header: JWTHeaderParameters }>>()
    expect(new JWT<Claims>({}).verify('t')).type.toBe<Promise<{ payload: Claims, header: JWTHeaderParameters }>>()
    expect(new JWT<Claims>({}).sign).type.not.toBeCallableWith({ sub: 1 })
    expect(new AsterFlow().use).type.not.toBeCallableWith(jwtPlugin, { algorithm: 'none' })
  })

  test('errors and route extensions', () => {
    expect(new JWTError('x', 'TOKEN_EXPIRED').code).type.toBe<JWTErrorCode>()
    expect(new JWTError('x', 'TOKEN_EXPIRED').publicCode).type.toBe<JWTPublicCode>()
    expect<RouteExtensions['jwt']>().type.toBe<JWTRouteOptions<object> | undefined>()
  })

  test('.jwt() on a pathless builder keeps internals hidden', () => {
    const route = new Method().type(Method.GET).jwt({ scopes: ['x'] })
    route.handler(({ request }) => {
      expect(request.jwt).type.toBe<JWTRegisteredPayload>()
      return undefined as never
    })
    expect(route).type.not.toHaveProperty('extensions')
    expect(route).type.not.toHaveProperty('path')
    expect(route).type.not.toHaveProperty('getHandler')
    expect(route).type.not.toHaveProperty('mount')
    expect(RouteInspector.inspect(route).extensions.jwt).type.toBe<JWTRouteOptions<object> | undefined>()
  })
})

describe('auth-facing APIs', () => {
  test('signatures', () => {
    expect(BearerToken.fromAuthorization('Bearer x')).type.toBe<string | undefined>()
    expect(new JWTError('x', 'FORBIDDEN').toPublic()).type.toBe<JWTPublicError>()
    expect<JWTPublicError>().type.toBe<{ status: number, publicCode: JWTPublicCode, message: string }>()
    expect(AuthChallenge.build('Basic', { realm: 'r', charset: undefined })).type.toBe<string>()
    expect(AuthChallenge.quote('x')).type.toBe<string>()
    expect(AuthChallenge.isSafe('x')).type.toBe<boolean>()
    expect(AuthChallenge.isSafe).type.toBe<(value: string) => boolean>()
    expect(AuthChallenge.token68('Negotiate', 'abc==')).type.toBe<string>()
    expect(AuthChallenge.token68).type.not.toBeCallableWith('Negotiate', 1)
    expect(new JWTError('x', 'FORBIDDEN').toResponse(new AsterResponse(), { realm: 'r', challenge: ['a', 'b'] })).type.toBe<AsterResponse>()
  })

  test('invalid inputs', () => {
    expect(new JWTError('x', 'FORBIDDEN').toResponse).type.not.toBeCallableWith(new AsterResponse(), { realm: 'r', challenge: 1 })
    expect(AuthChallenge.build).type.not.toBeCallableWith('Basic', { realm: 1 })
    expect(BearerToken.fromAuthorization).type.not.toBeCallableWith(1)
  })

  test('follow-up 2: challenge false, applyHeaders, overrides and parse', () => {
    const error = new JWTError('x', 'FORBIDDEN')
    expect(error.toResponse(new AsterResponse(), { realm: 'r', challenge: false })).type.toBe<AsterResponse>()
    expect(error.toResponse).type.not.toBeCallableWith(new AsterResponse(), { realm: 'r', challenge: true })
    expect(error.applyHeaders(new AsterResponse(), { realm: 'r', challenge: [] })).type.toBe<AsterResponse>()
    expect(error.toResponse(new AsterResponse(), { realm: 'r', publicCode: 'TOKEN_INVALID', message: 'm', describe: true })).type.toBe<AsterResponse>()
    expect(error.toResponse).type.not.toBeCallableWith(new AsterResponse(), { realm: 'r', publicCode: 1 })
    expect<JWTErrorResponseOptions['challenge']>().type.toBe<string | readonly string[] | false | undefined>()
    expect(AuthChallenge.parse('Basic', undefined)).type.toBe<string | undefined>()
    expect(AuthChallenge.parse).type.not.toBeCallableWith('Basic', 1)
  })

  test('follow-up 3: retryAfter false and caller publicCode', () => {
    const error = new JWTError('x', 'JWKS_UNAVAILABLE')
    expect(error.toResponse(new AsterResponse(), { realm: 'r', retryAfter: false })).type.toBe<AsterResponse>()
    expect(error.toResponse).type.not.toBeCallableWith(new AsterResponse(), { realm: 'r', retryAfter: true })
    expect(error.toResponse(new AsterResponse(), { realm: 'r', publicCode: 'UNAVAILABLE' })).type.toBe<AsterResponse>()
    expect<JWTErrorResponseOptions['publicCode']>().type.toBe<JWTPublicCode | undefined>()
    expect<JWTErrorResponseOptions<'UNAVAILABLE'>['publicCode']>().type.toBe<'UNAVAILABLE' | undefined>()
    expect<JWTErrorResponseOptions['retryAfter']>().type.toBe<number | false | undefined>()
    expect(error.toResponse<'UNAVAILABLE'>).type.not.toBeCallableWith(new AsterResponse(), { realm: 'r', publicCode: 'NOPE' })
  })
})
