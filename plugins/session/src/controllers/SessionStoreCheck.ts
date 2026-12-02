import type { SessionRecord, SessionStore } from '../types/session'
import { SessionIdGenerator } from './SessionIdGenerator'

/**
 * Checks that a `SessionStore` follows the contract the plugin relies on. Meant for the
 * test suite of a store; it works with any test runner and only touches IDs it creates.
 *
 * @example
 * ```ts
 * test('RedisStore follows the session store contract', () => SessionStoreCheck.run(new RedisStore(redis)))
 * ```
 */
export class SessionStoreCheck {
  /** TTL of the entries that must expire. */
  static readonly #SHORT = 1
  /** TTL of the entries that must outlive the wait. */
  static readonly #LONG = 60
  /** Wait for a one-second TTL, with room for stores that round up or count whole seconds. */
  static readonly #WAIT = 2_200

  /**
   * Runs every check (about 2 seconds, because the expiration is real).
   *
   * @param store - Store under test; it is not closed.
   * @throws {AggregateError} One `Error` per broken rule.
   */
  static async run(store: SessionStore): Promise<void> {
    const errors: Error[] = []
    const check = (ok: boolean, rule: string) => {
      if (!ok) errors.push(new Error(rule))
    }
    const ids = { unknown: SessionIdGenerator.generate(), live: SessionIdGenerator.generate(), short: SessionIdGenerator.generate(), touched: SessionIdGenerator.generate() }
    const { unknown, live, short, touched } = ids
    const read = async (id: string) => SessionStoreCheck.#value(await store.get(id))

    try {
      check(await store.get(unknown) === undefined, 'get() of an unknown ID must return undefined')
      check(await store.set(unknown, SessionStoreCheck.#record('late'), SessionStoreCheck.#LONG, { create: false }) === false, 'set() with create: false must return false for an unknown ID')
      check(await store.get(unknown) === undefined, 'set() with create: false must not create the session (a logout would be undone)')
      check(await store.touch(unknown, SessionStoreCheck.#record('late'), SessionStoreCheck.#LONG) === false, 'touch() must return false for an unknown ID')
      check(await store.get(unknown) === undefined, 'touch() must not create the session')
      await store.destroy(unknown)

      const first = SessionStoreCheck.#record('first')
      check(await store.set(live, first, SessionStoreCheck.#LONG, { create: true }) === true, 'set() with create: true must return true')
      const stored = await store.get(live)
      check(SessionStoreCheck.#value(stored) === 'first' && stored?.createdAt === first.createdAt, 'get() must return the data and createdAt that set() wrote')
      if (stored) (stored.data as Record<string, unknown>).value = 'changed'
      check(await read(live) === 'first', 'changing a record returned by get() must not change the store')
      check(await store.set(live, SessionStoreCheck.#record('second'), SessionStoreCheck.#LONG, { create: false }) === true, 'set() with create: false must return true for an existing ID')
      check(await read(live) === 'second', 'set() with create: false must update an existing session')
      await store.destroy(live)
      check(await store.get(live) === undefined, 'get() after destroy() must return undefined')
      check(await store.set(live, SessionStoreCheck.#record('late'), SessionStoreCheck.#LONG, { create: false }) === false, 'set() with create: false must return false after destroy()')
      check(await store.get(live) === undefined, 'a destroyed session must not come back')

      await store.set(short, SessionStoreCheck.#record('short'), SessionStoreCheck.#SHORT, { create: true })
      await store.set(touched, SessionStoreCheck.#record('touched'), SessionStoreCheck.#SHORT, { create: true })
      check(await store.touch(touched, SessionStoreCheck.#record('ignored'), SessionStoreCheck.#LONG) === true, 'touch() must return true for an existing ID')
      await new Promise((resolve) => setTimeout(resolve, SessionStoreCheck.#WAIT))
      check(await store.set(short, SessionStoreCheck.#record('late'), SessionStoreCheck.#LONG, { create: false }) === false, 'set() with create: false must return false after the TTL (in seconds)')
      check(await store.get(short) === undefined, 'get() must return undefined after the TTL (in seconds)')
      check(await read(touched) === 'touched', 'touch() must extend the TTL and keep the data')
    } finally {
      await Promise.all(Object.values(ids).map((id) => store.destroy(id)))
    }
    if (errors.length > 0) throw new AggregateError(errors, `The session store breaks ${errors.length} rule(s):\n${errors.map((error) => `- ${error.message}`).join('\n')}`)
  }

  static #record(value: string): SessionRecord {
    const now = Date.now()
    return { data: { value } as SessionRecord['data'], createdAt: now, expiresAt: now + SessionStoreCheck.#LONG * 1000 }
  }

  static #value(record: SessionRecord | undefined): unknown {
    return record && (record.data as Record<string, unknown>).value
  }
}
