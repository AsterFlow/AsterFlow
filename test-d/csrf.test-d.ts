import { Method } from '@asterflow/router'
import { AsterRequest } from '@asterflow/request'
import {
  CSRF_FAILURE_CODES,
  CsrfError,
  csrfPlugin,
  DEFAULT_CSRF_CONFIG,
  type CsrfConfig,
  type CsrfErrorCode,
  type CsrfFailure,
  type CsrfFailureCode,
  type CsrfSessionStore
} from '@asterflow/csrf'
// Internals (not exported by the package): typed via source.
import { CsrfFailures } from '../plugins/csrf/src/controllers/CsrfFailures'
import type { CsrfDefaults } from '../plugins/csrf/src/types/csrf'
import { CsrfFetchMetadata } from '../plugins/csrf/src/controllers/CsrfFetchMetadata'
import { CsrfOrigin } from '../plugins/csrf/src/controllers/CsrfOrigin'
import { CsrfSession } from '../plugins/csrf/src/controllers/CsrfSession'
import { CsrfSettings } from '../plugins/csrf/src/controllers/CsrfSettings'
import type { ResolvedCsrfSettings } from '../plugins/csrf/src/types/csrfSettings'
import { CsrfTokens } from '../plugins/csrf/src/controllers/CsrfTokens'
import { describe, expect, test } from 'tstyche'

describe('csrf', () => {
  test('request.csrfToken() / csrfRotate() resolve to a string', () => {
    const request = {} as AsterRequest
    expect(request.csrfToken()).type.toBe<Promise<string>>()
    expect(request.csrfRotate()).type.toBe<Promise<string>>()
    expect(request.csrfRotate({ sessionId: 'next' })).type.toBe<Promise<string>>()
    expect(request.csrfRotate).type.not.toBeCallableWith({ sessionId: 1 })
  })

  test('route extension', () => {
    const method = new Method({ path: '/x' })
    expect(method.csrf(false)).type.toBe<typeof method>()
    expect(method.csrf({ header: 'X-Token', originCheck: 'strict', trustedOrigins: ['https://a', /b/] })).type.toBe<typeof method>()
    expect(method.csrf).type.not.toBeCallableWith(123)
    expect(method.csrf).type.not.toBeCallableWith({ originCheck: 'loose' })
  })

  test('config', () => {
    expect<CsrfConfig>().type.toBeAssignableFrom({ secrets: ['a', 'b'], mode: 'double-submit' as const })
    expect<CsrfConfig>().type.toBeAssignableFrom({ mode: 'synchronizer' as const })
    expect<CsrfConfig>().type.toBeAssignableFrom({ secrets: 'a' })
    expect<CsrfConfig>().type.not.toBeAssignableFrom({ secrets: 123 })
    expect<CsrfConfig>().type.toBeAssignableFrom({ selfOrigin: 'https://a', allowUnboundTokens: true, maxBodyBytes: 10 })
    expect<CsrfConfig>().type.not.toBeAssignableFrom({ mode: 'stateless' as const })
    expect<CsrfConfig>().type.not.toBeAssignableFrom({ cookie: { sameSite: 'none' as const } })
    expect<CsrfConfig>().type.toBeAssignableFrom({ mask: true })
    expect<CsrfConfig>().type.not.toBeAssignableFrom({ mask: 'yes' })
    expect(csrfPlugin.name).type.toBe<'csrf'>()
  })

  test('defaults are readonly and complete', () => {
    expect(DEFAULT_CSRF_CONFIG.mode).type.toBe<'double-submit' | 'synchronizer'>()
    expect(DEFAULT_CSRF_CONFIG.tokenBytes).type.toBe<number>()
    expect(DEFAULT_CSRF_CONFIG).type.toBe<CsrfDefaults>()
    expect(() => {
      // @ts-expect-error -- `DEFAULT_CSRF_CONFIG` is read-only.
      DEFAULT_CSRF_CONFIG.mode = 'synchronizer'
    }).type.toBe<() => void>()
  })

  test('classes and codes', () => {
    expect(CSRF_FAILURE_CODES.TOKEN_INVALID).type.toBe<'CSRF_TOKEN_INVALID'>()
    expect<CsrfFailureCode>().type.toBe<'CSRF_TOKEN_MISSING' | 'CSRF_TOKEN_INVALID' | 'CSRF_TOKEN_MALFORMED' | 'CSRF_ORIGIN_MISMATCH' | 'CSRF_FETCH_SITE_REJECTED' | 'CSRF_SESSION_MISSING'>()
    expect(CsrfFailures.TOKEN_MISSING).type.toBe<CsrfFailure>()
    expect(new CsrfError('m', 'SECRET_MISSING').code).type.toBe<CsrfErrorCode>()
    expect(CsrfError).type.not.toBeConstructableWith('m', 'NOPE')
    expect<CsrfFailure['status']>().type.toBe<403 | 500>()
    expect<CsrfSessionStore>().type.toBeAssignableFrom(new Map<string, unknown>())
    expect<CsrfSessionStore>().type.not.toBeAssignableFrom({ get: () => 1 })
  })

  test('internals', () => {
    expect(CsrfTokens.generate()).type.toBe<string>()
    expect(CsrfTokens.equal('a', 'b')).type.toBe<boolean>()
    expect(CsrfOrigin.parse('x')).type.toBe<string | undefined>()
    expect(CsrfFetchMetadata.check({}, CsrfOrigin.trusted())).type.toBe<CsrfFailure | undefined>()
    expect(CsrfSession.detect({} as AsterRequest)).type.toBe<Promise<CsrfSessionStore | undefined>>()
    const settings = CsrfSettings.resolve({})
    expect(settings).type.toBe<ResolvedCsrfSettings>()
    if (settings.mode === 'double-submit') expect(settings.signer.hasWeakSecret).type.toBe<boolean>()
    else expect(settings.signer).type.toBe<undefined>()
  })
})
