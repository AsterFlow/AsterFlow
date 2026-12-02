import { describe, expect, jest, mock, spyOn, test } from 'bun:test'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { CorsPolicy, type CorsOptions, type CorsRequest } from '../plugins/cors/src/index'

const policy = (options: Partial<CorsOptions> = {}) => new CorsPolicy({ ...CorsPolicy.DEFAULTS, ...options })

function req(headers: Record<string, string> = {}, method = 'GET'): CorsRequest {
  return new Request({} as never, {
    getBody: () => undefined,
    getHeaders: () => headers,
    getMethod: () => method,
    getPathname: () => '/'
  }) as CorsRequest
}

const pre = (headers: Record<string, string> = {}) =>
  req({ origin: 'https://a.test', 'access-control-request-method': 'PUT', ...headers }, 'OPTIONS')

describe('CorsPolicy: options', () => {
  test('defaults', () => {
    const p = policy()
    expect(p.methods).toEqual(['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE'])
    expect(p.allowedHeaders).toBeUndefined()
    expect(p.maxAge).toBeUndefined()
    expect(p.optionsSuccessStatus).toBe(204)
    expect(p.warnings).toEqual([])
  })

  test('normalization: only Fetch-normalized methods uppercased, header names lowercase and deduped', () => {
    const p = policy({ methods: ['get', ' Patch ', 'GET', 'delete', 'PATCH'], allowedHeaders: ['X-A', 'x-a', 'Content-Type'], exposedHeaders: ['X-Id', 'x-id'], maxAge: 0 })
    expect(p.methods).toEqual(['GET', 'Patch', 'DELETE', 'PATCH'])
    expect(p.matcherTimeoutMs).toBe(5000)
    expect(p.allowedHeaders).toEqual(['x-a', 'content-type'])
    expect(p.exposedHeaders).toEqual(['X-Id'])
    expect(p.maxAge).toBe(0)
  })

  test('invalid options throw TypeError', () => {
    for (const options of [
      { origin: [] },
      { origin: 'not a url' },
      { origin: 'https://a.test/path' },
      { origin: 'https://a.test?q=1' },
      { origin: 'https://user@a.test' },
      { origin: 'https://u:p@a.test' },
      { origin: 'https://a.test#x' },
      { origin: 'https://a.test#' },
      { origin: '*', credentials: true },
      { optionsSuccessStatus: 201 as never },
      { credentials: 'true' as never },
      { preflightContinue: 1 as never },
      { allowPrivateNetwork: undefined as never },
      { matcherTimeoutMs: 0 },
      { matcherTimeoutMs: 1.5 },
      { exposedHeaders: 'X' as never },
      { origin: [1] as never },
      { maxAge: -1 },
      { maxAge: 1.5 },
      { maxAge: Number.NaN },
      { methods: 'GET' as never },
      { methods: ['GET POST'] },
      { allowedHeaders: [1] as never }
    ] as Partial<CorsOptions>[]) {
      expect(() => policy(options)).toThrow(TypeError)
    }
    expect(() => policy({ origin: '*', credentials: true })).toThrow('list the allowed origins, or pass origin: true')
    expect(() => policy({ optionsSuccessStatus: 201 as never })).toThrow('"optionsSuccessStatus" must be 200 or 204')
    expect(() => policy({ credentials: 'true' as never })).toThrow('"credentials" must be a boolean')
    expect(new CorsPolicy({ ...CorsPolicy.DEFAULTS, matcherTimeoutMs: undefined }).matcherTimeoutMs).toBe(5000)
  })

  test('warnings', () => {
    expect(policy({ origin: ['null', /a\.test/] }).warnings).toEqual([
      expect.stringContaining('origin "null" is allowed'),
      expect.stringContaining('/a\\.test/ is not anchored')
    ])
    expect(policy({ origin: /^https:\/\/a\.test$/ }).warnings).toEqual([])
    expect(policy({ origin: /^https:\/\/(?:a|b)\.test(?::[0-9]+)?$/ }).warnings).toEqual([])
    expect(policy({ origin: /^https:\/\/[a.]+\.test$/ }).warnings).toEqual([])
    const risky = policy({ origin: true, credentials: true, methods: ['*'], allowedHeaders: ['*'], exposedHeaders: ['*', 'X-Id'] })
    expect(risky.warnings).toEqual([
      expect.stringContaining('origin true reflects every Origin'),
      expect.stringContaining('methods "*"'),
      expect.stringContaining('allowedHeaders "*"'),
      expect.stringContaining('exposedHeaders "*"')
    ])
    expect(risky.exposedHeaders).toEqual(['X-Id'])
  })

  test('regex pitfalls: top-level alternation and unescaped dot', () => {
    expect(policy({ origin: /^https:\/\/a\.com|evil\.com$/ }).warnings).toEqual([expect.stringContaining('top-level "|"')])
    expect(policy({ origin: /^https:\/\/a.com$/ }).warnings).toEqual([expect.stringContaining('unescaped "."')])
  })

  test('for() ignores undefined keys of a route override', () => {
    const config = { ...CorsPolicy.DEFAULTS, allowedHeaders: ['X-A'], origin: 'https://a.test' }
    const loose = CorsPolicy.for(config, { allowedHeaders: undefined, origin: undefined, maxAge: 5 })
    expect(loose?.allowedHeaders).toEqual(['x-a'])
    expect(loose?.maxAge).toBe(5)
  })

  test('for() caches per (config, route) and returns null for false', () => {
    const config = { ...CorsPolicy.DEFAULTS }
    const route = { origin: 'https://a.test' }
    expect(CorsPolicy.for(config)).toBe(CorsPolicy.for(config))
    expect(CorsPolicy.for(config, route)).toBe(CorsPolicy.for(config, route))
    expect(CorsPolicy.for(config, route)).not.toBe(CorsPolicy.for(config))
    expect(CorsPolicy.for(config, false)).toBeNull()
    expect(CorsPolicy.for(config, undefined)).toBe(CorsPolicy.for(config))
  })
})

describe('CorsPolicy: origin matching', () => {
  test('inspect().preflight truth table', () => {
    const preflight = (request: CorsRequest) => CorsPolicy.inspect(request).preflight
    expect(preflight(pre())).toBe(true)
    expect(preflight(req({ origin: 'https://a.test', 'access-control-request-method': 'PUT' }, 'options'))).toBe(true)
    expect(preflight(req({ origin: 'https://a.test' }, 'OPTIONS'))).toBe(false)
    expect(preflight(req({ 'access-control-request-method': 'PUT' }, 'OPTIONS'))).toBe(false)
    expect(preflight(req({ origin: 'https://a.test', 'access-control-request-method': 'PUT' }))).toBe(false)
  })

  test('actual headers: "*" reuses one frozen object; a reflected origin shares the precomputed extras', async () => {
    const any = policy({ exposedHeaders: ['X-Id'] })
    const first = await any.actualHeaders(req({ origin: 'https://a.test' }))
    expect(first).toEqual({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Id', Vary: 'Origin' })
    expect(Object.isFrozen(first)).toBe(true)
    expect(await any.actualHeaders(req({ origin: 'https://b.test' }))).toBe(first)
    const reflect = policy({ origin: true, credentials: true, exposedHeaders: ['X-Id'] })
    expect(await reflect.actualHeaders(req({ origin: 'https://a.test' }))).toEqual({
      'Access-Control-Allow-Origin': 'https://a.test',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'X-Id',
      Vary: 'Origin'
    })
  })

  test('list with strings and RegExp; g flag does not alternate', async () => {
    const p = policy({ origin: ['https://a.test', /^https:\/\/[a-z]+\.b\.test$/g] })
    expect(await p.allowOrigin(req({ origin: 'https://a.test' }))).toBe('https://a.test')
    for (let i = 0; i < 3; i++) expect(await p.allowOrigin(req({ origin: 'https://x.b.test' }))).toBe('https://x.b.test')
    expect(await p.allowOrigin(req({ origin: 'https://evil.test' }))).toBeNull()
    expect(await p.allowOrigin(req())).toBeNull()
  })

  test('malformed Origin values are denied in every mode', async () => {
    const malformed = [
      '', 'https://a.test, https://b.test', 'https://a.test/x', 'https://a test', 'a.test',
      'https://e.test@a.test', 'https://a.test?x', 'https://a.test#x', 'https://a.test\\x',
      'https://a.test\x00', 'https://a.test\x7f', 'https://a.t\xe9st'
    ]
    for (const origin of malformed) {
      expect(await policy({ origin: true }).allowOrigin(req({ origin }))).toBeNull()
      expect(await policy().allowOrigin(req({ origin }))).toBeNull()
    }
    expect(await policy({ origin: true }).allowOrigin(req({ origin: 'http://localhost:3000' }))).toBe('http://localhost:3000')
    expect(await policy({ origin: true }).allowOrigin(req({ origin: 'http://[::1]:8080' }))).toBe('http://[::1]:8080')
    expect(await policy({ origin: true }).allowOrigin(req({ origin: 'https://xn--bcher-kva.test' }))).toBe('https://xn--bcher-kva.test')
  })

  test('origin normalization: default port, distinct non-default port; unanchored regex is permissive', async () => {
    expect(await policy({ origin: 'https://a.test:443' }).allowOrigin(req({ origin: 'https://a.test' }))).toBe('https://a.test')
    expect(await policy({ origin: 'https://a.test' }).allowOrigin(req({ origin: 'https://a.test:8443' }))).toBeNull()
    // The reason for the "not anchored" warning: it matches an attacker's domain.
    expect(await policy({ origin: /a\.test/ }).allowOrigin(req({ origin: 'https://a.test.evil.com' }))).toBe('https://a.test.evil.com')
  })

  test('true reflects anything including null; null only when listed', async () => {
    expect(await policy({ origin: true }).allowOrigin(req({ origin: 'null' }))).toBe('null')
    expect(await policy({ origin: 'https://a.test' }).allowOrigin(req({ origin: 'null' }))).toBeNull()
    expect(await policy({ origin: 'null' }).allowOrigin(req({ origin: 'null' }))).toBe('null')
  })

  test('matcher: sync, non-boolean truthy, rejection with and without logger', async () => {
    const seen: unknown[] = []
    expect(await policy({ origin: (origin, request) => { seen.push(request); return origin === 'https://a.test' } }).allowOrigin(req({ origin: 'https://a.test' }))).toBe('https://a.test')
    expect(seen).toHaveLength(1)
    expect(await policy({ origin: (() => 1) as never }).allowOrigin(req({ origin: 'https://a.test' }))).toBeNull()
    const failing = policy({ origin: async () => { throw new Error('x') } })
    const logger = { error: mock(() => {}) }
    expect(await failing.allowOrigin(req({ origin: 'https://a.test' }), logger)).toBeNull()
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(await failing.allowOrigin(req({ origin: 'https://a.test' }))).toBeNull()
  })

  test('matcher: a hung async matcher times out after the default 5000ms, is denied and logged', async () => {
    jest.useFakeTimers()
    try {
      const hung = policy({ origin: () => new Promise<boolean>(() => {}) })
      const logger = { error: mock(() => {}) }
      const pending = hung.allowOrigin(req({ origin: 'https://a.test' }), logger)
      // The matcher is called synchronously; the timer of the race is already scheduled.
      expect(jest.getTimerCount()).toBe(1)
      jest.advanceTimersByTime(4999)
      expect(logger.error).not.toHaveBeenCalled()
      jest.advanceTimersByTime(1)
      expect(await pending).toBeNull()
      expect(logger.error).toHaveBeenCalledTimes(1)
      expect(logger.error).toHaveBeenCalledWith('CORS origin matcher timed out; origin denied', undefined, { Origin: 'https://a.test', TimeoutMs: 5000 })
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  test('matcher: a fast async matcher clears its race timer', async () => {
    jest.useFakeTimers()
    const clear = spyOn(globalThis, 'clearTimeout')
    try {
      const fast = policy({ origin: async () => true })
      expect(await fast.allowOrigin(req({ origin: 'https://a.test' }))).toBe('https://a.test')
      expect(clear).toHaveBeenCalledTimes(1)
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      clear.mockRestore()
      jest.useRealTimers()
    }
  })

  test('matcher: a non-native thenable is awaited (and raced)', async () => {
    // Not a native `Promise` (from another realm or an ORM), only an object with `then`.
    class Thenable implements PromiseLike<boolean> {
      constructor(readonly value: boolean) {}
      then<A = boolean, B = never>(onFulfilled?: ((value: boolean) => A | PromiseLike<A>) | null, onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
        return Promise.resolve(this.value).then(onFulfilled, onRejected)
      }
    }
    const thenable = (value: boolean) => new Thenable(value)
    expect(thenable(true)).not.toBeInstanceOf(Promise)
    expect(await policy({ origin: () => thenable(true) }).allowOrigin(req({ origin: 'https://a.test' }))).toBe('https://a.test')
    expect(await policy({ origin: () => thenable(false) }).allowOrigin(req({ origin: 'https://a.test' }))).toBeNull()
    // A `then` that is not a function is not a thenable: a synchronous value other than `true` is a refusal.
    expect(await policy({ origin: (() => ({ then: true })) as never }).allowOrigin(req({ origin: 'https://a.test' }))).toBeNull()
  })

  test('matcher: failure logs are throttled per policy with a suppressed count', async () => {
    const now = spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const failing = policy({ origin: () => { throw new Error('db down') } })
      const logger = { error: mock(() => {}) }
      for (const origin of ['https://a.test', 'https://b.test', 'https://c.test']) {
        expect(await failing.allowOrigin(req({ origin }), logger)).toBeNull()
      }
      expect(logger.error).toHaveBeenCalledTimes(1)
      expect(logger.error).toHaveBeenCalledWith('CORS origin matcher failed; origin denied', expect.any(Error), { Origin: 'https://a.test' })
      // Without a logger it does not count as suppressed.
      expect(await failing.allowOrigin(req({ origin: 'https://d.test' }))).toBeNull()
      now.mockReturnValue(1_060_000)
      expect(await failing.allowOrigin(req({ origin: 'https://e.test' }), logger)).toBeNull()
      expect(logger.error).toHaveBeenCalledTimes(2)
      expect(logger.error).toHaveBeenLastCalledWith('CORS origin matcher failed; origin denied', expect.any(Error), { Origin: 'https://e.test', Suppressed: 2 })
      expect(await failing.allowOrigin(req({ origin: 'https://f.test' }), logger)).toBeNull()
      expect(logger.error).toHaveBeenCalledTimes(2)
      // Another policy has its own counter.
      const other = policy({ origin: () => { throw new Error('x') } })
      expect(await other.allowOrigin(req({ origin: 'https://a.test' }), logger)).toBeNull()
      expect(logger.error).toHaveBeenCalledTimes(3)
    } finally {
      now.mockRestore()
    }
  })
})

describe('CorsPolicy: headers', () => {
  test('actual request headers', async () => {
    expect(await policy().actualHeaders(req({ origin: 'https://a.test' }))).toEqual({ 'Access-Control-Allow-Origin': '*', Vary: 'Origin' })
    expect(await policy({ origin: 'https://b.test' }).actualHeaders(req({ origin: 'https://a.test' }))).toEqual({ Vary: 'Origin' })
    expect(await policy({ origin: 'https://a.test', credentials: true, exposedHeaders: ['X-Id'] }).headers(req({ origin: 'https://a.test' }))).toEqual({
      'Access-Control-Allow-Origin': 'https://a.test',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'X-Id',
      Vary: 'Origin'
    })
  })

  test('preflight: methods wildcard with and without credentials', async () => {
    expect((await policy({ methods: ['*'] }).headers(pre()))['Access-Control-Allow-Methods']).toBe('*')
    expect((await policy({ origin: true, methods: ['*'], credentials: true }).preflightHeaders(pre()))['Access-Control-Allow-Methods']).toBe('PUT')
    expect((await policy({ origin: true, methods: ['*'], credentials: true }).preflightHeaders(pre({ 'access-control-request-method': 'BAD METHOD' })))['Access-Control-Allow-Methods']).toBeUndefined()
    expect((await policy({ methods: [] }).preflightHeaders(pre()))['Access-Control-Allow-Methods']).toBeUndefined()
    expect((await policy({ methods: ['patch'] }).preflightHeaders(pre({ 'access-control-request-method': 'patch' })))['Access-Control-Allow-Methods']).toBe('patch')
  })

  test('credentialed preflight carries Allow-Credentials', async () => {
    expect(await policy({ origin: 'https://a.test', credentials: true }).preflightHeaders(pre())).toMatchObject({
      'Access-Control-Allow-Origin': 'https://a.test',
      'Access-Control-Allow-Credentials': 'true'
    })
  })

  test('actual OPTIONS/HEAD requests never get preflight-only headers', async () => {
    const p = policy({ maxAge: 600, methods: ['*'], allowedHeaders: ['X-A'] })
    for (const request of [req({ origin: 'https://a.test' }, 'OPTIONS'), req({ origin: 'https://a.test', 'access-control-request-method': 'PUT' }, 'HEAD')]) {
      expect(await p.headers(request)).toEqual({ 'Access-Control-Allow-Origin': '*', Vary: 'Origin' })
    }
  })

  test('inspect reads the headers once and picks the route method', () => {
    const getHeaders = mock(() => ({ origin: 'https://a.test', 'access-control-request-method': 'PUT' }))
    const request = new Request({} as never, { getBody: () => undefined, getHeaders, getMethod: () => 'OPTIONS', getPathname: () => '/' }) as CorsRequest
    expect(CorsPolicy.inspect(request)).toMatchObject({ preflight: true, routeMethod: 'PUT' })
    expect(getHeaders).toHaveBeenCalledTimes(1)
    expect(CorsPolicy.inspect(req({ origin: 'https://a.test' }, 'POST'))).toMatchObject({ preflight: false, routeMethod: 'POST' })
    expect(CorsPolicy.inspect(req({ origin: 'https://a.test', 'access-control-request-method': '' }, 'OPTIONS'))).toMatchObject({ preflight: true, routeMethod: '' })
  })

  test('inspect() is frozen, carries its request and is reused by headers()', async () => {
    const getHeaders = mock(() => ({ origin: 'https://a.test', 'access-control-request-method': 'PUT' }))
    const request = new Request({} as never, { getBody: () => undefined, getHeaders, getMethod: () => 'OPTIONS', getPathname: () => '/' }) as CorsRequest
    const info = CorsPolicy.inspect(request)
    expect(info.request).toBe(request)
    expect(Object.isFrozen(info)).toBe(true)
    const matcher = mock<(origin: string, request: CorsRequest) => boolean>(() => true)
    const p = new CorsPolicy({ ...CorsPolicy.DEFAULTS, origin: matcher })
    const fromInfo = await p.headers(info)
    expect(getHeaders).toHaveBeenCalledTimes(1)
    expect(fromInfo['Access-Control-Allow-Methods']).toBeDefined()
    expect(matcher).toHaveBeenLastCalledWith('https://a.test', request)
    expect(await p.headers(request)).toEqual(fromInfo)
    expect(await p.actualHeaders(CorsPolicy.inspect(req({ origin: 'https://b.test' })))).toEqual({ 'Access-Control-Allow-Origin': 'https://b.test', Vary: 'Origin' })
    expect(await p.preflightHeaders(info)).toEqual(fromInfo)
  })

  test('a hand-built info is not trusted: it is treated as a request', async () => {
    const other = req({ origin: 'https://b.test' })
    const forged = { request: other, headers: { origin: 'https://evil.test' }, preflight: false, routeMethod: 'GET' }
    await expect(policy().headers(forged as never)).rejects.toThrow(TypeError)
  })

  test('preflight: allowed headers', async () => {
    const asked = { 'access-control-request-headers': 'Authorization, X-A' }
    expect((await policy().preflightHeaders(pre()))['Access-Control-Allow-Headers']).toBeUndefined()
    expect((await policy().preflightHeaders(pre({ 'access-control-request-headers': ' , ;' })))['Access-Control-Allow-Headers']).toBeUndefined()
    expect((await policy({ allowedHeaders: ['*'] }).preflightHeaders(pre(asked)))['Access-Control-Allow-Headers']).toBe('*, Authorization')
    expect((await policy({ allowedHeaders: ['*'] }).preflightHeaders(pre()))['Access-Control-Allow-Headers']).toBe('*')
    expect((await policy({ origin: true, allowedHeaders: ['*'], credentials: true }).preflightHeaders(pre(asked)))['Access-Control-Allow-Headers']).toBe('authorization, x-a')
    expect((await policy({ allowedHeaders: ['X-B'] }).preflightHeaders(pre(asked)))['Access-Control-Allow-Headers']).toBe('x-b')
    expect((await policy({ allowedHeaders: [] }).preflightHeaders(pre(asked)))['Access-Control-Allow-Headers']).toBeUndefined()
  })

  test('preflight: denied origin, max age, private network vary', async () => {
    expect(await policy({ origin: 'https://b.test', allowPrivateNetwork: true }).preflightHeaders(pre())).toEqual({
      Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers, Access-Control-Request-Private-Network'
    })
    expect((await policy({ maxAge: 0 }).preflightHeaders(pre()))['Access-Control-Max-Age']).toBe('0')
    expect((await policy({ allowPrivateNetwork: true }).preflightHeaders(pre({ 'access-control-request-private-network': 'false' })))['Access-Control-Allow-Private-Network']).toBeUndefined()
  })
})

describe('CorsPolicy.applyTo', () => {
  const apply = (header: Record<string, string>, cors: Record<string, string>) => {
    const response = new AsterResponse({ context: { header, cookies: {} } })
    CorsPolicy.applyTo(response, cors)
    return response.context.header
  }

  test('merges Vary case-insensitively under one key', () => {
    expect(apply({}, { Vary: 'Origin' })).toEqual({ Vary: 'Origin' })
    expect(apply({ Vary: 'Accept' }, { Vary: 'Origin' })).toEqual({ Vary: 'Accept, Origin' })
    expect(apply({ vary: 'origin, Accept', 'X-Other': '1' }, { Vary: 'Origin' })).toEqual({ 'X-Other': '1', Vary: 'origin, Accept' })
    expect(apply({ VARY: '*' }, { Vary: 'Origin' })).toEqual({ Vary: '*' })
    expect(apply({ vary: ' , ' }, {})).toEqual({})
  })

  test('non-string Vary values are coerced like Headers.set; null/undefined are skipped', () => {
    expect(apply({ Vary: 5 as never, 'X-Other': '1' }, { Vary: 'Origin' })).toEqual({ 'X-Other': '1', Vary: '5, Origin' })
    expect(apply({ Vary: undefined as never }, { Vary: 'Origin' })).toEqual({ Vary: 'Origin' })
    expect(apply({ vary: null as never }, { Vary: 'Origin' })).toEqual({ Vary: 'Origin' })
  })

  test('replaces case variants of CORS headers', () => {
    expect(apply({ 'access-control-allow-origin': 'x' }, { 'Access-Control-Allow-Origin': '*' })).toEqual({ 'Access-Control-Allow-Origin': '*' })
    expect(apply({ 'Content-Type': 'text/plain' }, {})).toEqual({ 'Content-Type': 'text/plain' })
  })

  test('drops every handler-set Access-Control-* header, even ones the policy does not emit', () => {
    expect(apply(
      { 'Access-Control-Allow-Origin': '*', 'access-control-allow-credentials': 'true', 'ACCESS-CONTROL-MAX-AGE': '1', 'X-Keep': '1' },
      { Vary: 'Origin' }
    )).toEqual({ 'X-Keep': '1', Vary: 'Origin' })
  })

  test('denied origin: a handler-set ACAO "*" never reaches the client', async () => {
    const header: Record<string, string> = { 'Access-Control-Allow-Origin': '*' }
    const response = new AsterResponse({ context: { header, cookies: {} } })
    CorsPolicy.applyTo(response, await policy({ origin: 'https://ok.test' }).headers(req({ origin: 'https://evil.test' })))
    expect(response.context.header).toEqual({ Vary: 'Origin' })
  })

  test('credentials: false policy drops a handler-set ACAC', async () => {
    const header: Record<string, string> = { 'Access-Control-Allow-Credentials': 'true' }
    const response = new AsterResponse({ context: { header, cookies: {} } })
    CorsPolicy.applyTo(response, await policy({ origin: 'https://a.test' }).headers(req({ origin: 'https://a.test' })))
    expect(response.context.header).toEqual({ 'Access-Control-Allow-Origin': 'https://a.test', Vary: 'Origin' })
  })
})
