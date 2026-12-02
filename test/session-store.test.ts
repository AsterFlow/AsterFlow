import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { MemoryStore, SessionError, SessionIdGenerator } from '../plugins/session/src/index'

const NOW = Date.UTC(2029, 5, 1)
const rec = (n: number) => ({ data: { n }, createdAt: NOW, expiresAt: NOW + 1000 })
afterEach(() => {
  setSystemTime()
})

describe('MemoryStore', () => {
  test('set/get/destroy/size/clear with cloned values', async () => {
    const store = new MemoryStore<{ n: number }>({ cleanupInterval: 0 })
    expect(store.timer).toBeUndefined()
    const r = rec(1)
    await store.set('a', r, 10, { create: true })
    r.data.n = 2
    const got = (await store.get('a'))!
    expect(got.data.n).toBe(1)
    got.data.n = 3
    expect((await store.get('a'))!.data.n).toBe(1)
    expect(store.size).toBe(1)
    await store.destroy('a')
    expect(await store.get('a')).toBeUndefined()
    await store.set('b', rec(1), 10, { create: true })
    store.clear()
    expect(store.size).toBe(0)
  })

  test('TTL expiry on get, touch refresh and sweep', async () => {
    setSystemTime(NOW)
    const store = new MemoryStore<{ n: number }>({ cleanupInterval: 0 })
    await store.set('a', rec(1), 1, { create: true })
    await store.set('b', rec(2), 1, { create: true })
    await store.touch('missing', rec(0), 10)
    expect(store.size).toBe(2)
    setSystemTime(NOW + 900)
    await store.touch('a', { ...rec(1), expiresAt: 5 }, 10)
    setSystemTime(NOW + 1500)
    expect(await store.get('b')).toBeUndefined()
    expect((await store.get('a'))!.expiresAt).toBe(5)
    setSystemTime(NOW + 20_000)
    expect(store.sweep()).toBe(1)
    expect(store.size).toBe(0)
  })

  test('maxEntries evicts the least recent', async () => {
    const store = new MemoryStore<{ n: number }>({ maxEntries: 2, cleanupInterval: 0 })
    await store.set('a', rec(1), 10, { create: true })
    await store.set('b', rec(2), 10, { create: true })
    await store.touch('a', rec(1), 10)
    await store.set('c', rec(3), 10, { create: true })
    expect(await store.get('b')).toBeUndefined()
    expect(await store.get('a')).toBeDefined()
    expect(store.size).toBe(2)
  })

  test('maxEntries sweeps expired entries before evicting live ones', async () => {
    setSystemTime(NOW)
    const store = new MemoryStore<{ n: number }>({ maxEntries: 2, cleanupInterval: 0 })
    await store.set('live', rec(1), 100, { create: true })
    await store.set('short', rec(2), 1, { create: true })
    setSystemTime(NOW + 2000)
    await store.set('new', rec(3), 100, { create: true })
    expect(await store.get('live')).toBeDefined()
    expect(await store.get('new')).toBeDefined()
    expect(store.size).toBe(2)
  })

  test('timer is unref, runs the sweep and is cleared by close()', async () => {
    setSystemTime(NOW)
    const intervals = spyOn(globalThis, 'setInterval')
    const clears = spyOn(globalThis, 'clearInterval')
    try {
      const store = new MemoryStore<{ n: number }>({ cleanupInterval: 5 })
      expect(store.timer!.hasRef()).toBe(false)
      const [tick, ms] = intervals.mock.calls.at(-1)! as unknown as [() => void, number]
      expect(ms).toBe(5)
      await store.set('a', rec(1), 1, { create: true })
      setSystemTime(NOW + 1500)
      tick()
      expect(store.size).toBe(0)
      store.close()
      expect(clears).toHaveBeenCalledWith(store.timer)
      new MemoryStore().close()
    } finally {
      intervals.mockRestore()
      clears.mockRestore()
    }
  })
})

describe('SessionIdGenerator', () => {
  test('unique 256-bit ids and validation', () => {
    const ids = new Set(Array.from({ length: 100 }, () => SessionIdGenerator.generate()))
    expect(ids.size).toBe(100)
    for (const id of ids) expect(SessionIdGenerator.isValid(id)).toBe(true)
    for (const bad of ['', 'a'.repeat(42), `${'a'.repeat(42)}=`, 42, undefined]) expect(SessionIdGenerator.isValid(bad)).toBe(false)
    expect(SessionIdGenerator.isToken('x')).toBe(true)
    for (const bad of ['', 'x'.repeat(257), 1]) expect(SessionIdGenerator.isToken(bad)).toBe(false)
  })

  test('rejects invalid maxEntries and cleanupInterval', () => {
    for (const maxEntries of [0, -1, Number.NaN, 1.5, Infinity]) {
      const error = (() => { try { new MemoryStore({ maxEntries, cleanupInterval: 0 }) } catch (e) { return e } })()
      expect((error as SessionError).code).toBe('INVALID_OPTION')
    }
    for (const cleanupInterval of [-1, Number.NaN, Infinity]) {
      expect(() => new MemoryStore({ cleanupInterval })).toThrow(SessionError)
    }
  })
})
