const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/

/** Codings of one `Accept-Encoding` header, resolved against a server list. */
interface Negotiated {
  /** Acceptable codings, best first. */
  readonly ranked: readonly string[]
  /** Whether the body may be sent without a coding. */
  readonly identity: boolean
}

/**
 * `Accept-Encoding` parsing and negotiation (RFC 9110 §12.5.3), shared by the plugins that pick a content-coding.
 *
 * @internal
 */
export class AcceptEncoding {
  /** Per-request limits: huge headers do not cost O(n) allocations (browsers send < 100 bytes). */
  static readonly MAX_LENGTH = 1024
  static readonly MAX_MEMBERS = 32
  /** Distinct headers memoized per `available` list before the memo is reset (real traffic sends a handful). */
  static readonly MEMO_SIZE = 64

  /** `available` list -> header -> result; keyed weakly so route lists are collected with their options. */
  static readonly #memo = new WeakMap<readonly string[], Map<string, Negotiated>>()

  /**
   * Coding (lowercase; `x-gzip` becomes `gzip`) -> q. Members with an invalid q
   * (`q=abc`, `q=2`) are dropped. Repetitions: the highest q wins. Only the
   * first `MAX_LENGTH` characters / `MAX_MEMBERS` members are read.
   */
  static parse(header: string): Map<string, number> {
    const result = new Map<string, number>()
    for (const member of AcceptEncoding.#bound(header).split(',', AcceptEncoding.MAX_MEMBERS)) {
      const [rawName = '', ...params] = member.split(';')
      let name = rawName.trim().toLowerCase()
      if (!name) continue
      if (name === 'x-gzip') name = 'gzip'

      let q = 1
      let valid = true
      for (const param of params) {
        const [key = '', value = ''] = param.split('=').map((part) => part.trim())
        if (key.toLowerCase() !== 'q') continue
        if (!QVALUE.test(value)) valid = false
        else q = Number(value)
      }
      if (!valid) continue
      result.set(name, Math.max(q, result.get(name) ?? 0))
    }
    return result
  }

  /**
   * Codings of `available` the client accepts, best first: highest q, then the
   * server order. A coding the client likes less than a listed `identity` is
   * left out. Empty without a header. Treat `available` as immutable: results are memoized per array.
   */
  static rank<E extends string>(header: string | undefined, available: readonly E[]): readonly E[] {
    return header === undefined ? [] : AcceptEncoding.#negotiated(header, available).ranked as readonly E[]
  }

  /**
   * Best coding of `available`, `'identity'` to send without a coding, or
   * `null` when not even `identity` is acceptable (the caller should still send
   * without a coding; there is no 406 here). Without a header: `identity`.
   */
  static negotiate<E extends string>(header: string | undefined, available: readonly E[]): E | 'identity' | null {
    if (header === undefined) return 'identity'
    const { ranked, identity } = AcceptEncoding.#negotiated(header, available)
    return (ranked[0] as E | undefined) ?? (identity ? 'identity' : null)
  }

  /** Memoized result of one header for one list. */
  static #negotiated(header: string, available: readonly string[]): Negotiated {
    let memo = AcceptEncoding.#memo.get(available)
    if (!memo) AcceptEncoding.#memo.set(available, memo = new Map())
    let result = memo.get(header)
    if (!result) {
      result = AcceptEncoding.#resolve(header, available)
      // Bounded: a client cycling headers only costs a reset, never unbounded memory.
      if (memo.size >= AcceptEncoding.MEMO_SIZE) memo.clear()
      memo.set(header, result)
    }
    return result
  }

  static #resolve(header: string, available: readonly string[]): Negotiated {
    const accepted = AcceptEncoding.parse(header)
    const star = accepted.get('*')
    const quality = (encoding: string): number => accepted.get(encoding) ?? star ?? 0
    // `identity` only competes with the codings when listed; without an entry it is just acceptable.
    const identity = accepted.get('identity')
    return {
      ranked: available
        .filter((encoding) => quality(encoding) > 0 && quality(encoding) >= (identity ?? 0))
        .sort((a, b) => quality(b) - quality(a)),
      identity: (identity ?? (star === 0 ? 0 : 1)) > 0
    }
  }

  /** Cuts at `MAX_LENGTH` dropping the partial member (a cut `br;q=0` would become `br` with q=1). */
  static #bound(header: string): string {
    if (header.length <= AcceptEncoding.MAX_LENGTH) return header
    const cut = header.slice(0, AcceptEncoding.MAX_LENGTH)
    return header[AcceptEncoding.MAX_LENGTH] === ',' ? cut : cut.slice(0, Math.max(cut.lastIndexOf(','), 0))
  }
}
