import { describe, expect, test } from 'bun:test'
import { AcceptEncoding } from '../../../packages/response/src/index'

describe('AcceptEncoding', () => {
  const all: string[] = ['br', 'gzip', 'deflate', 'zstd']
  test.each([
    [undefined, 'identity'],
    ['', 'identity'],
    ['gzip', 'gzip'],
    ['GZIP', 'gzip'],
    ['x-gzip', 'gzip'],
    ['gzip;q=0, br', 'br'],
    ['gzip;q=0', 'identity'],
    ['*;q=0', null],
    ['*;q=0, identity', 'identity'],
    ['identity;q=0', null],
    ['*', 'br'],
    ['*;q=0.5', 'br'],
    ['gzip, br', 'br'],
    ['gzip;q=1, br;q=0.5', 'gzip'],
    ['deflate , gzip ; q=0.9', 'deflate'],
    ['gzip;q=abc, deflate', 'deflate'],
    ['gzip;q=2', 'identity'],
    ['gzip;q=0.5, identity', 'identity'],
    ['gzip;q=0.5, identity;q=0.5', 'gzip'],
    ['lz4', 'identity'],
    ['gzip;level=1', 'gzip'],
    [',, ;q=1, gzip', 'gzip'],
    ['zstd', 'zstd']
  ] as const)('%p → %p', (header, expected) => {
    expect(AcceptEncoding.negotiate(header, all)).toBe(expected)
  })

  test('parse keeps the highest q of repeated codings', () => {
    expect(AcceptEncoding.parse('gzip;q=0.2, gzip;q=0.8, br;q=0.123')).toEqual(new Map([['gzip', 0.8], ['br', 0.123]]))
    expect(AcceptEncoding.parse('gzip;q=0.1234').size).toBe(0)
  })

  test('parse is bounded in length and members', () => {
    const many = Array.from({ length: 100 }, (_, i) => `c${i}`).join(',')
    expect(AcceptEncoding.parse(many).size).toBe(AcceptEncoding.MAX_MEMBERS)
    expect(AcceptEncoding.parse(`${' '.repeat(AcceptEncoding.MAX_LENGTH)}, gzip`).size).toBe(0)
    expect(AcceptEncoding.parse(`${'x'.repeat(AcceptEncoding.MAX_LENGTH + 5)}`).size).toBe(0)
  })

  test('a member straddling MAX_LENGTH is dropped, not truncated', () => {
    const straddle = `gzip${' '.repeat(AcceptEncoding.MAX_LENGTH - 7)},br;q=0`
    expect(AcceptEncoding.parse(straddle)).toEqual(new Map([['gzip', 1]]))
    expect(AcceptEncoding.negotiate(straddle, ['br', 'gzip'])).toBe('gzip')
    expect(AcceptEncoding.negotiate(`${' '.repeat(AcceptEncoding.MAX_LENGTH - 3)},br;q=0`, ['br'])).toBe('identity')
  })

  test('rank lists the acceptable codings, best first, with the server order as tie-break', () => {
    expect(AcceptEncoding.rank(undefined, all)).toEqual([])
    expect(AcceptEncoding.rank('br;q=0.1, gzip;q=1', ['br', 'gzip'])).toEqual(['gzip', 'br'])
    expect(AcceptEncoding.rank('gzip, br', ['br', 'gzip'])).toEqual(['br', 'gzip'])
    expect(AcceptEncoding.rank('br;q=0, *', ['br', 'gzip'])).toEqual(['gzip'])
    expect(AcceptEncoding.rank('br;q=0.2, gzip, identity;q=0.5', ['br', 'gzip'])).toEqual(['gzip'])
  })

  test('results are memoized per list and stay bounded', () => {
    const available = ['br', 'gzip'] as const
    const first = AcceptEncoding.rank('gzip, br', available)
    expect(AcceptEncoding.rank('gzip, br', available)).toBe(first)
    expect(AcceptEncoding.negotiate('gzip, br', ['gzip'])).toBe('gzip')
    for (let i = 0; i <= AcceptEncoding.MEMO_SIZE; i++) {
      expect(AcceptEncoding.negotiate(`gzip;q=0.${i % 10}, x-${i}`, available)).toBe(i % 10 === 0 ? 'identity' : 'gzip')
    }
    expect(AcceptEncoding.rank('gzip, br', available)).not.toBe(first)
  })
})
