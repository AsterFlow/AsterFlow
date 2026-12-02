import { describe, expect, test } from 'bun:test'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { ClientAddress } from '../plugins/rate-limit/src/controllers/ClientAddress'
import { RateLimitHeaders } from '../plugins/rate-limit/src/controllers/RateLimitHeaders'
import { RateLimitPolicy } from '../plugins/rate-limit/src/controllers/RateLimitPolicy'
import {
  MemoryStore,
  RateLimiter,
  type RateLimitConfig,
  type RateLimitOptions,
  type RateLimitResult,
  type RateLimitRoute
} from '../plugins/rate-limit/src/index'

const makeRequest = (raw: unknown, headers: Record<string, string> = {}) => new Request(raw as never, {
  getBody: () => undefined,
  getHeaders: () => headers,
  getMethod: () => 'GET',
  getPathname: () => '/'
})

const header = (response: AsterResponse, name: string) => (response.context.header as Record<string, string>)[name]

describe('MemoryStore', () => {
  test('increments, expires, resets and clears', () => {
    let now = 0
    const store = new MemoryStore({ clock: () => now, sweepIntervalMs: 100 })
    expect(store.increment('a', 50)).toBe(1)
    expect(store.increment('a', 50)).toBe(2)
    expect(store.get('a')).toBe(2)
    expect(store.get('missing')).toBeUndefined()

    now = 50
    expect(store.get('a')).toBeUndefined()
    expect(store.increment('a', 50)).toBe(1)

    store.reset('a')
    expect(store.size).toBe(0)
    store.increment('b', 10)
    store.increment('c', 10)
    expect(store.size).toBe(2)
    store.clear()
    expect(store.size).toBe(0)
  })

  test('expired keys are swept only after the sweep interval', () => {
    let now = 0
    const store = new MemoryStore({ clock: () => now, sweepIntervalMs: 100 })
    store.increment('old', 10)
    store.increment('fresh', 1_000)
    now = 60
    expect(store.get('old')).toBeUndefined()
    expect(store.size).toBe(2)
    now = 100
    expect(store.get('fresh')).toBe(1)
    expect(store.size).toBe(1)
  })

  test('the sweep is incremental: at most sweepBatchSize entries per call', () => {
    let now = 0
    const store = new MemoryStore({ clock: () => now, sweepIntervalMs: 100, sweepBatchSize: 2 })
    for (let i = 0; i < 5; i++) store.increment(`k${i}`, 10)
    now = 100
    store.get('x')
    expect(store.size).toBe(3)
    store.get('x')
    expect(store.size).toBe(1)
    // Last entry + end of the sweep; the next one only after another interval.
    store.get('x')
    expect(store.size).toBe(0)
    store.increment('late', 10)
    now = 150
    store.get('x')
    expect(store.size).toBe(1)
    now = 200
    store.get('x')
    expect(store.size).toBe(0)
  })

  test('clear() drops an in-progress sweep', () => {
    let now = 0
    const store = new MemoryStore({ clock: () => now, sweepIntervalMs: 0, sweepBatchSize: 1 })
    store.increment('a', 10)
    store.increment('b', 10)
    now = 20
    store.get('x')
    store.clear()
    store.increment('c', 10)
    expect(store.get('c')).toBe(1)
  })

  test('maxKeys evicts the oldest key and the size never exceeds it', () => {
    let now = 0
    const evicted: string[] = []
    const store = new MemoryStore({ clock: () => now, maxKeys: 3, onLiveEviction: (key) => evicted.push(key) })
    for (let i = 0; i < 10; i++) {
      store.increment(`k${i}`, 1_000)
      expect(store.size).toBeLessThanOrEqual(3)
    }
    expect(store.get('k6')).toBeUndefined()
    expect(store.get('k7')).toBe(1)
    expect(store.get('k9')).toBe(1)
    // An existing key evicts no one.
    expect(store.increment('k7', 1_000)).toBe(2)
    expect(store.size).toBe(3)

    // A reinserted expired key goes to the end: it is no longer the oldest.
    now = 2_000
    expect(store.increment('k7', 1_000)).toBe(1)
    store.increment('new', 1_000)
    expect(store.get('k7')).toBe(1)
    expect(store.get('k8')).toBeUndefined()
    expect(store.maxKeys).toBe(3)
    expect(evicted).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6'])
  })

  test('maxKeys evicts an expired entry before a live one', () => {
    let now = 0
    const store = new MemoryStore({ clock: () => now, maxKeys: 3, sweepIntervalMs: 1_000_000 })
    store.increment('live-old', 10_000)
    store.increment('short', 100)
    store.increment('live', 10_000)
    now = 500
    // `short` expired but is not the oldest: it is evicted, not the live counter `live-old`.
    store.increment('new', 10_000)
    expect(store.get('live-old')).toBe(1)
    expect(store.get('live')).toBe(1)
    expect(store.get('new')).toBe(1)
    expect(store.size).toBe(3)
  })

  test('maxKeys scans at most EVICTION_SCAN entries, then drops the oldest live one', () => {
    let now = 0
    const max = MemoryStore.EVICTION_SCAN + 1
    const evicted: string[] = []
    const store = new MemoryStore({ clock: () => now, maxKeys: max, sweepIntervalMs: 1_000_000, onLiveEviction: (key) => evicted.push(key) })
    for (let i = 0; i < MemoryStore.EVICTION_SCAN; i++) store.increment(`live${i}`, 10_000)
    store.increment('short', 100)
    now = 500
    store.increment('new', 10_000)
    // `short` (expired) is beyond the search window: the oldest live one is evicted.
    expect(store.get('live0')).toBeUndefined()
    expect(evicted).toEqual(['live0'])
    expect(store.size).toBe(max)
  })

  test('live eviction calls onLiveEviction every time, otherwise warns once', () => {
    const evicted: string[] = []
    const store = new MemoryStore({ maxKeys: 1, onLiveEviction: (key) => evicted.push(key) })
    store.increment('a', 60_000)
    store.increment('b', 60_000)
    store.increment('c', 60_000)
    expect(evicted).toEqual(['a', 'b'])

    const original = process.emitWarning
    const warnings: unknown[] = []
    process.emitWarning = ((...args: unknown[]) => { warnings.push(args) }) as typeof process.emitWarning
    try {
      const silent = new MemoryStore({ maxKeys: 1 })
      for (const key of ['a', 'b', 'c', 'd']) silent.increment(key, 60_000)
    } finally {
      process.emitWarning = original
    }
    expect(warnings).toHaveLength(1)
    expect(String((warnings[0] as unknown[])[0])).toContain('maxKeys (1)')
  })

  test('defaults to Date.now', () => {
    const store = new MemoryStore()
    expect(store.increment('k', 60_000)).toBe(1)
    expect(store.get('k')).toBe(1)
    expect(store.maxKeys).toBe(100_000)
  })

  test('validates its options and the ttl', () => {
    const invalid: Record<string, unknown>[] = [
      { clock: 1 },
      { sweepIntervalMs: Number.NaN },
      { sweepIntervalMs: -1 },
      { sweepIntervalMs: Infinity },
      { sweepIntervalMs: '1' },
      { sweepBatchSize: 0 },
      { sweepBatchSize: 1.5 },
      { maxKeys: 0 },
      { maxKeys: Number.NaN },
      { onLiveEviction: 'x' }
    ]
    for (const options of invalid) expect(() => new MemoryStore(options as never)).toThrow(TypeError)
    expect(() => new MemoryStore({ sweepIntervalMs: 0, sweepBatchSize: 1, maxKeys: 1 })).not.toThrow()

    const store = new MemoryStore()
    for (const ttl of [Number.NaN, 0, -1, Infinity, '1']) expect(() => store.increment('k', ttl as number)).toThrow(TypeError)
    expect(store.size).toBe(0)
  })
})

describe('ClientAddress', () => {
  test('fromRaw prefers socket.remoteAddress over the framework-computed ip', () => {
    expect(ClientAddress.fromRaw(null)).toBeUndefined()
    expect(ClientAddress.fromRaw('text')).toBeUndefined()
    expect(ClientAddress.fromRaw({ ip: '1.1.1.1', socket: { remoteAddress: '2.2.2.2' } })).toBe('2.2.2.2')
    expect(ClientAddress.fromRaw({ ip: '1.1.1.1', socket: { remoteAddress: '' } })).toBe('1.1.1.1')
    expect(ClientAddress.fromRaw({ ip: '', socket: {} })).toBeUndefined()
    expect(ClientAddress.fromRaw({ socket: { remoteAddress: '' } })).toBeUndefined()
    expect(ClientAddress.fromRaw({})).toBeUndefined()
  })

  test('fromSocket prefers the adapter getIp()', () => {
    const withIp = (ip: string | undefined) => new Request({ socket: { remoteAddress: '2.2.2.2' } } as never, {
      getBody: () => undefined, getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/', getIp: () => ip
    })
    expect(ClientAddress.fromSocket(withIp('1.1.1.1'))).toBe('1.1.1.1')
    expect(ClientAddress.fromSocket(withIp(''))).toBe('2.2.2.2')
    expect(ClientAddress.fromSocket(withIp(undefined))).toBe('2.2.2.2')
    expect(ClientAddress.fromSocket(makeRequest({ socket: { remoteAddress: '3.3.3.3' } }))).toBe('3.3.3.3')
  })

  test('fromForwarded parses RFC 7239 elements', () => {
    expect(ClientAddress.fromForwarded(undefined, true)).toBeUndefined()
    expect(ClientAddress.fromForwarded('for="[2001:db8::1]:4711"', true)).toBe('2001:db8::1')
    expect(ClientAddress.fromForwarded('for="[::1"', true)).toBe('::1')
    expect(ClientAddress.fromForwarded('proto=http;For=192.0.2.60:80', true)).toBe('192.0.2.60')
    expect(ClientAddress.fromForwarded('for=unknown', true)).toBe('unknown')
    expect(ClientAddress.fromForwarded('proto=http;by=1.1.1.1', true)).toBeUndefined()
    expect(ClientAddress.fromForwarded('for, for=2.2.2.2', true)).toBeUndefined()

    const chain = 'for=1.1.1.1, for=2.2.2.2;proto=https'
    expect(ClientAddress.fromForwarded(chain, true)).toBe('1.1.1.1')
    expect(ClientAddress.fromForwarded(chain, 1)).toBe('2.2.2.2')
    expect(ClientAddress.fromForwarded(chain, 2)).toBe('1.1.1.1')
    expect(ClientAddress.fromForwarded(chain, 5)).toBe('1.1.1.1')
  })

  test('fromForwarded ignores separators inside quoted-strings', () => {
    // `proto="a,b"` does not create a third element: with trustProxy 2 the right hop is 1.1.1.1.
    const quoted = 'for=1.1.1.1;proto="a,b", for=2.2.2.2'
    expect(ClientAddress.fromForwarded(quoted, 2)).toBe('1.1.1.1')
    expect(ClientAddress.fromForwarded(quoted, 1)).toBe('2.2.2.2')
    expect(ClientAddress.fromForwarded('ext="x;y\\",z";for=3.3.3.3', true)).toBe('3.3.3.3')
    expect(ClientAddress.fromForwarded('for="1.1.1\\.1"', true)).toBe('1.1.1.1')
    expect(ClientAddress.fromForwarded('for="1.1.1.1\\', true)).toBe('1.1.1.1')
    // The first `for=` of an element applies.
    expect(ClientAddress.fromForwarded('for=4.4.4.4;for=5.5.5.5', true)).toBe('4.4.4.4')
  })

  test('isClosed detects a destroyed raw request or socket', () => {
    expect(ClientAddress.isClosed(undefined)).toBe(false)
    expect(ClientAddress.isClosed('raw')).toBe(false)
    expect(ClientAddress.isClosed({})).toBe(false)
    expect(ClientAddress.isClosed({ socket: { destroyed: false } })).toBe(false)
    expect(ClientAddress.isClosed({ socket: { destroyed: true } })).toBe(true)
    expect(ClientAddress.isClosed({ destroyed: true })).toBe(true)
  })

  test('fromXForwardedFor picks by trusted hops', () => {
    expect(ClientAddress.fromXForwardedFor(undefined, 1)).toBeUndefined()
    expect(ClientAddress.fromXForwardedFor(' 1.1.1.1 , 2.2.2.2:8080 ', true)).toBe('1.1.1.1')
    expect(ClientAddress.fromXForwardedFor(' 1.1.1.1 , 2.2.2.2:8080 ', 1)).toBe('2.2.2.2')
    expect(ClientAddress.fromXForwardedFor('2001:db8::5', 2)).toBe('2001:db8::5')
  })

  test('normalize canonicalises and masks IPv6', () => {
    expect(ClientAddress.normalize(undefined, 56)).toBeUndefined()
    expect(ClientAddress.normalize('garbage', 56)).toBeUndefined()
    expect(ClientAddress.normalize('10.0.0.1', 56)).toBe('10.0.0.1')
    expect(ClientAddress.normalize('::ffff:10.0.0.1', 56)).toBe('10.0.0.1')
    expect(ClientAddress.normalize('::FFFF:0a00:0001', 56)).toBe('10.0.0.1')
    expect(ClientAddress.normalize('fe80::1%eth0', false)).toBe('fe80::1')
    expect(ClientAddress.normalize('2001:db8:abcd:12ff::1', 56)).toBe('2001:db8:abcd:1200::/56')
    expect(ClientAddress.normalize('::1', 56)).toBe('::/56')
    expect(ClientAddress.normalize('2001:DB8::', false)).toBe('2001:db8::')
    expect(ClientAddress.normalize('1:2:3:4:5:6:7:8', false)).toBe('1:2:3:4:5:6:7:8')
    expect(ClientAddress.normalize('1:2:3:4:5:6:7:8', 64)).toBe('1:2:3:4::/64')
    expect(ClientAddress.normalize('1:0:1:0:0:1:0:0', false)).toBe('1:0:1::1:0:0')
    // NAT64 (RFC 6052, 64:ff9b::/96): the embedded IPv4, not the gateway's /56.
    expect(ClientAddress.normalize('64:ff9b::1.2.3.4', false)).toBe('1.2.3.4')
    expect(ClientAddress.normalize('64:ff9b::102:304', 56)).toBe('1.2.3.4')
    expect(ClientAddress.normalize('64:ff9b:1::102:304', false)).toBe('64:ff9b:1::102:304')
    expect(ClientAddress.normalize('2001:db8::1', 128)).toBe('2001:db8::1/128')
  })

  test('resolve trusts only the configured proxy header, never falling back to the other', () => {
    const raw = { socket: { remoteAddress: '9.9.9.9' } }
    const headers = { 'forwarded': 'for=1.1.1.1', 'x-forwarded-for': '2.2.2.2' }
    expect(ClientAddress.resolve(makeRequest(raw, headers), { trustProxy: false, ipv6Subnet: 56 })).toBe('9.9.9.9')
    expect(ClientAddress.resolve(makeRequest(raw, headers), { trustProxy: 0, ipv6Subnet: 56 })).toBe('9.9.9.9')
    // XFF default: `Forwarded` (which the client can inject) is ignored.
    expect(ClientAddress.resolve(makeRequest(raw, headers), { trustProxy: true, ipv6Subnet: 56 })).toBe('2.2.2.2')
    expect(ClientAddress.resolve(makeRequest(raw, { 'forwarded': 'for=9.9.9.9', 'x-forwarded-for': '5.5.5.5' }), { trustProxy: 1, ipv6Subnet: 56 })).toBe('5.5.5.5')
    expect(ClientAddress.resolve(makeRequest(raw, { forwarded: 'for=1.1.1.1' }), { trustProxy: 1, ipv6Subnet: 56, proxyHeader: 'x-forwarded-for' })).toBe('9.9.9.9')
    // `forwarded`: RFC 7239 only; invalid falls back to the socket, not to XFF.
    expect(ClientAddress.resolve(makeRequest(raw, headers), { trustProxy: true, ipv6Subnet: 56, proxyHeader: 'forwarded' })).toBe('1.1.1.1')
    expect(ClientAddress.resolve(makeRequest(raw, { 'forwarded': 'for=unknown', 'x-forwarded-for': '2.2.2.2' }), { trustProxy: 1, ipv6Subnet: 56, proxyHeader: 'forwarded' })).toBe('9.9.9.9')
    expect(ClientAddress.resolve(makeRequest(raw, { 'forwarded': 'for=_hidden', 'x-forwarded-for': 'junk' }), { trustProxy: true, ipv6Subnet: 56 })).toBe('9.9.9.9')
    expect(ClientAddress.resolve(makeRequest({ ip: '::ffff:3.3.3.3' }), { trustProxy: true, ipv6Subnet: 56 })).toBe('3.3.3.3')
    expect(ClientAddress.resolve(makeRequest(new globalThis.Request('http://local/')), { trustProxy: false, ipv6Subnet: 56 })).toBeUndefined()
  })
})

describe('RateLimitPolicy', () => {
  test('DEFAULTS are pinned', () => {
    expect(RateLimitPolicy.DEFAULTS).toEqual({
      limit: 60,
      window: 60_000,
      algorithm: 'fixed-window',
      name: 'default',
      headers: 'draft-11',
      legacyHeaders: false,
      trustProxy: false,
      proxyHeader: 'x-forwarded-for',
      ipv6Subnet: 56,
      staggerWindows: true,
      message: 'Too many requests, please try again later.',
      failOpen: true,
      onMissingKey: 'shared'
    })
  })

  test('DEFAULTS and the option lists are frozen', () => {
    expect(Object.isFrozen(RateLimitPolicy.DEFAULTS)).toBe(true)
    expect(Object.isFrozen(RateLimitPolicy.ALGORITHMS)).toBe(true)
    expect(Object.isFrozen(RateLimitPolicy.PROXY_HEADERS)).toBe(true)
    expect(Object.isFrozen(RateLimitPolicy.MISSING_KEY_MODES)).toBe(true)
    expect(() => { (RateLimitPolicy.DEFAULTS as RateLimitConfig).limit = 1 }).toThrow(TypeError)
  })

  test('validate rejects invalid options', () => {
    const base = { limit: 1, window: 1_000 }
    const invalid: unknown[] = [
      { ...base, limit: -1 },
      { ...base, limit: 1.5 },
      { ...base, limit: Number.NaN },
      { ...base, limit: Infinity },
      { ...base, window: 0 },
      { ...base, window: Infinity },
      { ...base, window: '1' },
      { ...base, algorithm: 'leaky-bucket' },
      { ...base, name: '' },
      { ...base, name: 'café' },
      { ...base, name: 'a\nb' },
      { ...base, name: 1 },
      { ...base, keyGenerator: 'ip' }
    ]
    for (const options of invalid) expect(() => RateLimitPolicy.validate(options as RateLimitOptions)).toThrow(TypeError)
    expect(() => RateLimitPolicy.validate({ ...base, limit: 0, algorithm: 'sliding-window', name: 'per "user"', keyGenerator: () => 'k' })).not.toThrow()
  })

  test('validateConfig rejects invalid plugin options', () => {
    const config = RateLimitPolicy.DEFAULTS
    const invalid: Partial<Record<keyof RateLimitConfig, unknown>>[] = [
      { headers: 'draft-7' },
      { trustProxy: -1 },
      { trustProxy: 1.5 },
      { trustProxy: 'yes' },
      { ipv6Subnet: 0 },
      { ipv6Subnet: 129 },
      { ipv6Subnet: true },
      { proxyHeader: 'x-real-ip' },
      { legacyHeaders: 'yes' },
      { staggerWindows: 1 },
      { failOpen: 'no' },
      { onMissingKey: 'drop' },
      { message: 42 },
      { store: { increment: () => 1 } },
      { skip: true },
      { clock: 0 }
    ]
    for (const patch of invalid) expect(() => RateLimitPolicy.validateConfig({ ...config, ...patch } as RateLimitConfig)).toThrow(TypeError)
    expect(() => RateLimitPolicy.validateConfig({ ...config, headers: false, trustProxy: 2, ipv6Subnet: false, store: new MemoryStore(), skip: () => false, clock: Date.now })).not.toThrow()
    expect(() => RateLimitPolicy.validateConfig({ ...config, headers: 'draft-6', trustProxy: true, onMissingKey: 'reject' })).not.toThrow()
  })

  test('from merges the route override over the base', () => {
    const keyGenerator = () => 'k'
    const global = RateLimitPolicy.from({ limit: 10, window: 1_000, algorithm: 'sliding-window', name: 'api', keyGenerator })
    expect(global).toMatchObject({ limit: 10, windowMs: 1_000, algorithm: 'sliding-window', name: 'api', namespace: 'global' })
    expect(global.keyGenerator).toBe(keyGenerator)

    const route = RateLimitPolicy.from({ limit: 10, window: 1_000, algorithm: 'sliding-window', name: 'api', keyGenerator }, { limit: 1, window: 500 }, 'route:get:/x')
    // No `name` on the route: derived name, distinct from the global one.
    expect(route).toMatchObject({ limit: 1, windowMs: 500, algorithm: 'sliding-window', name: 'api:get:/x', namespace: 'route:get:/x' })
    expect(route.keyGenerator).toBe(keyGenerator)

    const own = () => 'r'
    const named = RateLimitPolicy.from({ limit: 10, window: 1_000, keyGenerator }, { limit: 1, window: 1, name: 'login', keyGenerator: own }, 'route:post:/login')
    expect(named.keyGenerator).toBe(own)
    expect(named.name).toBe('login')

    const bare = RateLimitPolicy.from({ limit: 1, window: 1 })
    expect(bare).toMatchObject({ algorithm: 'fixed-window', name: 'default', quotedName: '"default"' })
    expect(bare.bucketKey('1.1.1.1', 7)).toBe('global|1.1.1.1|7')
    expect(RateLimitPolicy.from({ limit: 1, window: 1 }, { limit: 1, window: 1 }, 'route:get:/y').name).toBe('default:get:/y')
    // `from` expects already validated options (validateConfig / `.rateLimit()`): it does not validate again.
    expect(RateLimitPolicy.from({ limit: 1, window: 1 }, { limit: 1, window: 0 }).windowMs).toBe(0)
  })

  test('deriveName falls back to a hash for non-ASCII paths', () => {
    expect(RateLimitPolicy.deriveName('default', 'route:get:/café')).toMatch(/^default:[\w-]{12}$/)
    expect(RateLimitPolicy.deriveName('default', 'route:get:/café')).toBe(RateLimitPolicy.deriveName('default', 'route:get:/café'))
    expect(RateLimitPolicy.deriveName('default', 'route:get:/cafe')).toBe('default:get:/cafe')
  })

  test('windowSeconds is only set for whole seconds', () => {
    expect(RateLimitPolicy.from({ limit: 1, window: 60_000 }).windowSeconds).toBe(60)
    expect(RateLimitPolicy.from({ limit: 1, window: 1_500 }).windowSeconds).toBeUndefined()
    expect(RateLimitPolicy.from({ limit: 1, window: 500 }).windowSeconds).toBeUndefined()
  })

  test('bucketKey never collides across (namespace, client) pairs', () => {
    const a = RateLimitPolicy.from({ limit: 1, window: 1 }, { limit: 1, window: 1 }, 'route:get:/a|b')
    const b = RateLimitPolicy.from({ limit: 1, window: 1 }, { limit: 1, window: 1 }, 'route:get:/a')
    expect(a.bucketKey('c', 1)).not.toBe(b.bucketKey('b|c', 1))
    expect(b.bucketKey('x:1', 2)).not.toBe(b.bucketKey('x', 1))
    expect(b.bucketKey('%7C', 1)).not.toBe(b.bucketKey('|', 1))
    expect(b.bucketKey('a|b%c', 3)).toBe('route:get:/a|a%7Cb%25c|3')
    expect(RateLimitPolicy.escape('\ud800')).toBe('\ud800')
  })
})

describe('RateLimitHeaders', () => {
  const allowed: RateLimitResult = { key: 'k', policy: 'default', namespace: 'global', limit: 5, remaining: 4, count: 1, resetMs: 59_500, retryAfterMs: 0, allowed: true }
  const rejected: RateLimitResult = { ...allowed, remaining: 0, count: 6, resetMs: 1_200, retryAfterMs: 1_200, allowed: false }
  const policy = (name: string, window: number) => RateLimitPolicy.from({ limit: 5, window, name })
  const minute = policy('default', 60_000)
  const draft11 = { headers: 'draft-11', legacyHeaders: false } as const

  test('draft-11', () => {
    const response = RateLimitHeaders.apply(new AsterResponse(), allowed, minute, draft11)
    expect(header(response, 'RateLimit-Policy')).toBe('"default";q=5;w=60')
    expect(header(response, 'RateLimit')).toBe('"default";r=4;t=60')
    expect(header(response, 'Retry-After')).toBeUndefined()
    expect(header(response, 'X-RateLimit-Limit')).toBeUndefined()

    const escaped = RateLimitHeaders.apply(new AsterResponse(), allowed, policy('a"b\\c', 2_000), draft11)
    expect(header(escaped, 'RateLimit-Policy')).toBe('"a\\"b\\\\c";q=5;w=2')
  })

  test('w is omitted when the window is not a whole number of seconds', () => {
    const response = RateLimitHeaders.apply(new AsterResponse(), allowed, policy('default', 1_500), draft11)
    expect(header(response, 'RateLimit-Policy')).toBe('"default";q=5')
    const draft6 = RateLimitHeaders.apply(new AsterResponse(), allowed, policy('default', 500), { headers: 'draft-6', legacyHeaders: false })
    expect(header(draft6, 'RateLimit-Policy')).toBe('5')
  })

  test('draft-6, legacy and rejected results', () => {
    const response = RateLimitHeaders.apply(new AsterResponse(), rejected, minute, { headers: 'draft-6', legacyHeaders: true })
    expect(header(response, 'RateLimit-Limit')).toBe('5')
    expect(header(response, 'RateLimit-Remaining')).toBe('0')
    expect(header(response, 'RateLimit-Reset')).toBe('2')
    expect(header(response, 'RateLimit-Policy')).toBe('5;w=60')
    expect(header(response, 'X-RateLimit-Limit')).toBe('5')
    expect(header(response, 'X-RateLimit-Remaining')).toBe('0')
    expect(header(response, 'X-RateLimit-Reset')).toBe('2')
    expect(header(response, 'Retry-After')).toBe('2')

    const zero = RateLimitHeaders.apply(new AsterResponse(), { ...rejected, retryAfterMs: 0 }, minute, draft11)
    expect(header(zero, 'Retry-After')).toBe('1')
    expect(header(zero, 'RateLimit')).toBe('"default";r=0;t=1')
  })

  test('false sends only Retry-After', () => {
    const none = RateLimitHeaders.apply(new AsterResponse(), allowed, minute, { headers: false, legacyHeaders: false })
    expect(none.context.header).toEqual({})
    const refused = RateLimitHeaders.apply(new AsterResponse(), rejected, minute, { headers: false, legacyHeaders: false })
    expect(refused.context.header).toEqual({ 'Retry-After': '2' })
  })

  test('sfString escapes quotes and backslashes', () => {
    expect(RateLimitHeaders.sfString('a"b\\c')).toBe('"a\\"b\\\\c"')
  })
})

describe('RateLimiter', () => {
  const makeLimiter = (config: Partial<RateLimitConfig> = {}) => {
    const clock = { now: 0 }
    const limiter = new RateLimiter({ ...RateLimitPolicy.DEFAULTS, staggerWindows: false, clock: () => clock.now, ...config })
    return { limiter, clock }
  }

  test('fixed window allows `limit` hits and resets on the next window', async () => {
    const { limiter, clock } = makeLimiter({ limit: 2, window: 10_000 })
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, remaining: 1, count: 1, resetMs: 10_000, retryAfterMs: 0, policy: 'default', namespace: 'global', key: 'k' })
    clock.now = 4_000
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, remaining: 0 })
    expect(await limiter.consume('k')).toMatchObject({ allowed: false, remaining: 0, count: 3, retryAfterMs: 6_000, resetMs: 6_000 })
    clock.now = 10_000
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, count: 1 })
  })

  test('limit 0 rejects everything until the window end', async () => {
    const fixed = makeLimiter({ limit: 0, window: 10_000 })
    fixed.clock.now = 3_000
    expect(await fixed.limiter.consume('k')).toMatchObject({ allowed: false, retryAfterMs: 7_000 })
    const sliding = makeLimiter({ limit: 0, window: 10_000, algorithm: 'sliding-window' })
    sliding.clock.now = 3_000
    expect(await sliding.limiter.consume('k')).toMatchObject({ allowed: false, retryAfterMs: 7_000 })
  })

  test('sliding window weights the previous window', async () => {
    const { limiter, clock } = makeLimiter({ limit: 10, window: 60_000, algorithm: 'sliding-window' })
    for (let i = 0; i < 10; i++) expect((await limiter.consume('k')).allowed).toBe(true)
    clock.now = 90_000
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, remaining: 4, count: 1, retryAfterMs: 0 })
  })

  test('sliding window: allowed resetMs covers the next window too (quota fully back)', async () => {
    const { limiter, clock } = makeLimiter({ limit: 10, window: 10_000, algorithm: 'sliding-window' })
    clock.now = 4_000
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, resetMs: 16_000 })
  })

  test('static reset(request): no result is a no-op, foreign result throws, owned result clears', async () => {
    const { limiter } = makeLimiter({ limit: 1 })
    await RateLimiter.reset({})
    await expect(RateLimiter.reset({ rateLimit: await limiter.consume('x') })).rejects.toThrow('no owning limiter')
    const request = makeRequest({ ip: '1.1.1.1' })
    const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
    expect(await limiter.handle({ request, response: new AsterResponse(), logger: logger as never })).toBeUndefined()
    await RateLimiter.reset(request)
    expect((await limiter.consume('1.1.1.1')).allowed).toBe(true)
  })

  test('sliding retry while the current window still has room', async () => {
    const { limiter, clock } = makeLimiter({ limit: 4, window: 10_000, algorithm: 'sliding-window' })
    for (let i = 0; i < 4; i++) await limiter.consume('k')
    clock.now = 12_000
    // 4 * 0.8 + 1 = 4.2 > 4: waits until e' = 5000 (2 hits: 4 * 0.5 + 2 = 4).
    expect(await limiter.consume('k')).toMatchObject({ allowed: false, count: 1, retryAfterMs: 3_000 })
    clock.now = 15_000
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, count: 2, remaining: 0 })
  })

  test('sliding retry when the current window is full', async () => {
    const { limiter } = makeLimiter({ limit: 2, window: 10_000, algorithm: 'sliding-window' })
    await limiter.consume('k')
    await limiter.consume('k')
    expect(await limiter.consume('k')).toMatchObject({ allowed: false, count: 3, retryAfterMs: 16_667 })
  })

  test('slidingRetry never returns a negative delay', () => {
    expect(RateLimiter.slidingRetry(10, 10_000, 9_000, 1, 2)).toBe(0)
  })

  test('reset clears the current and previous windows', async () => {
    const { limiter, clock } = makeLimiter({ limit: 1, window: 10_000, algorithm: 'sliding-window' })
    await limiter.consume('k')
    clock.now = 10_000
    expect((await limiter.consume('k')).allowed).toBe(false)
    await limiter.reset('k')
    expect(await limiter.consume('k')).toMatchObject({ allowed: true, count: 1 })
  })

  test('reset(result) clears the counter of the policy that produced it', async () => {
    const { limiter } = makeLimiter({ limit: 10 })
    const route: RateLimitRoute = { path: '/login', methods: ['post'], definition: { extensions: { rateLimit: { limit: 1, window: 10_000 } } } }
    const policy = limiter.policyFor(route)!
    const first = await limiter.consume('k', policy)
    expect(first.namespace).toBe('route:post:/login')
    expect((await limiter.consume('k', policy)).allowed).toBe(false)
    await limiter.reset(first)
    expect((await limiter.consume('k', policy)).allowed).toBe(true)

    // Explicit with the route policy also works.
    await limiter.reset('k', policy)
    expect((await limiter.consume('k', policy)).allowed).toBe(true)

    await expect(limiter.reset({ ...first, namespace: 'route:get:/elsewhere' })).rejects.toThrow(TypeError)
  })

  test('staggerWindows shifts each key by a stable offset', async () => {
    expect(RateLimiter.offset('a', 60_000)).toBe(RateLimiter.offset('a', 60_000))
    expect(RateLimiter.offset('a', 60_000)).not.toBe(RateLimiter.offset('b', 60_000))
    for (const key of ['', 'a', '10.0.0.1', '2001:db8::/56']) {
      const offset = RateLimiter.offset(key, 1_000)
      expect(offset).toBeGreaterThanOrEqual(0)
      expect(offset).toBeLessThan(1_000)
    }

    const { limiter } = makeLimiter({ limit: 1, window: 60_000, staggerWindows: true })
    const offset = RateLimiter.offset('k', 60_000)
    expect((await limiter.consume('k')).resetMs).toBe(60_000 - offset)
  })

  test('ownerOf: results published by handle() map to their limiter; bare consume() results do not', async () => {
    const { limiter } = makeLimiter()
    expect(RateLimiter.ownerOf(await limiter.consume('k'))).toBeUndefined()

    const request = makeRequest({ ip: '1.1.1.1' })
    const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
    expect(await limiter.handle({ request, response: new AsterResponse(), logger: logger as never })).toBeUndefined()
    expect(RateLimiter.ownerOf(request.rateLimit!)).toBe(limiter)
    expect(RateLimiter.ownerOf(request.rateLimit!)).not.toBe(makeLimiter().limiter)

    // applyHeaders ignores results from another limiter.
    const other = new AsterResponse()
    makeLimiter().limiter.applyHeaders(request, other)
    expect(other.context.header).toEqual({})
    limiter.applyHeaders(request, other)
    expect(header(other, 'RateLimit')).toBe('"default";r=59;t=60')
  })

  test('reset(result) with the default staggerWindows: true uses the shifted window', async () => {
    const { limiter, clock } = makeLimiter({ limit: 1, window: 60_000, staggerWindows: true })
    // Offset index != aligned index at this instant.
    clock.now = 59_000
    expect(Math.floor((59_000 + RateLimiter.offset('k', 60_000)) / 60_000)).not.toBe(Math.floor(59_000 / 60_000))
    const result = await limiter.consume('k')
    expect(result.allowed).toBe(true)
    expect((await limiter.consume('k')).allowed).toBe(false)
    await limiter.reset(result)
    expect((await limiter.consume('k')).allowed).toBe(true)
  })

  test('an invalid count from the store is rejected as a store failure', async () => {
    const bad: [string, Partial<RateLimitConfig>['store']][] = [
      ['string', { increment: () => '1' as never, get: () => undefined, reset: () => {} }],
      ['NaN', { increment: () => Number.NaN, get: () => undefined, reset: () => {} }],
      ['zero', { increment: () => 0, get: () => undefined, reset: () => {} }],
      ['fraction', { increment: () => 1.5, get: () => undefined, reset: () => {} }]
    ]
    for (const [, store] of bad) await expect(makeLimiter({ store }).limiter.consume('k')).rejects.toThrow(TypeError)

    const negativePrevious = { increment: () => 1, get: () => -1, reset: () => {} }
    await expect(makeLimiter({ store: negativePrevious, algorithm: 'sliding-window' }).limiter.consume('k')).rejects.toThrow(/store\.get\(\) must return an integer >= 0/)
    const fine = { increment: () => 1, get: () => 0, reset: () => {} }
    expect((await makeLimiter({ store: fine, algorithm: 'sliding-window' }).limiter.consume('k')).allowed).toBe(true)
  })

  test('policyFor resolves and caches per route entry', () => {
    const { limiter } = makeLimiter()
    const route = (rateLimit?: RateLimitOptions | false): RateLimitRoute => ({ path: '/x', methods: ['get', 'post'], definition: { extensions: rateLimit === undefined ? {} : { rateLimit } } })

    expect(limiter.policyFor()).toBe(limiter.global)
    expect(limiter.policyFor(route())).toBe(limiter.global)
    expect(limiter.policyFor(route(false))).toBeNull()

    const custom = route({ limit: 1, window: 1_000 })
    const policy = limiter.policyFor(custom)
    expect(policy).toMatchObject({ limit: 1, windowMs: 1_000, namespace: 'route:get,post:/x', name: 'default:get,post:/x' })
    expect(limiter.policyFor(custom)).toBe(policy)
    const off = route(false)
    expect(limiter.policyFor(off)).toBeNull()
    expect(limiter.policyFor(off)).toBeNull()
  })

  test('uses a custom store, or creates a MemoryStore', async () => {
    const store = new MemoryStore()
    expect(makeLimiter({ store }).limiter.store).toBe(store)
    expect(makeLimiter().limiter.store).toBeInstanceOf(MemoryStore)
    expect(new RateLimiter(RateLimitPolicy.DEFAULTS).store).toBeInstanceOf(MemoryStore)
    expect(new RateLimiter(RateLimitPolicy.DEFAULTS).resolveKey(makeRequest({ ip: '1.1.1.1' }))).toBe('1.1.1.1')
    expect(makeLimiter().limiter.headerOptions).toEqual({ headers: 'draft-11', legacyHeaders: false })
  })

  test('the constructor validates the config', () => {
    expect(() => makeLimiter({ window: 0 })).toThrow(TypeError)
    expect(() => makeLimiter({ headers: 'x' as never })).toThrow(TypeError)
  })
})
