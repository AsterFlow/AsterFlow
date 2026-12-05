import { describe, expect, test } from 'bun:test'
import { ResultComparison } from '../../../benchmark/shared/comparison'
import type { BenchResult, Metric } from '../../../benchmark/shared/results'

const environment = { cpu: 'cpu a', cores: 8, platform: 'linux-x64', commit: 'aaa' }
const ms = (value: number): Metric => ({ value, unit: 'ms', better: 'lower' })
const rate = (value: number): Metric => ({ value, unit: 'req/s', better: 'higher' })
const result = (metrics: Record<string, Metric>, extra: Partial<BenchResult> = {}): BenchResult =>
  ({ kind: 'http', name: 'x', runtime: 'bun@1.4.0', date: '', environment, metrics, ...extra })

const verdicts = (before: BenchResult, after: BenchResult): Record<string, string> =>
  Object.fromEntries(new ResultComparison(before, after, 10).metrics().map(({ id, verdict }) => [id, verdict]))

describe('ResultComparison', () => {
  test('a latency that rounds from 0 to 1 ms is not a regression, a larger one is', () => {
    expect(verdicts(result({ latencyP50: ms(0), latencyP99: ms(2) }), result({ latencyP50: ms(1), latencyP99: ms(4) })))
      .toEqual({ latencyP50: '', latencyP99: 'regression' })
  })

  test('throughput, errors and informational metrics', () => {
    const errors = (value: number): Metric => ({ value, unit: 'count', better: 'lower' })
    expect(verdicts(
      result({ reqPerSec: rate(100), errors: errors(0), latencyMax: ms(1), same: rate(5) }),
      result({ reqPerSec: rate(80), errors: errors(3), latencyMax: ms(50), same: rate(5), added: rate(1) })
    )).toEqual({ reqPerSec: 'regression', errors: 'regression', latencyMax: 'info', same: '' })
    expect(verdicts(result({ reqPerSec: rate(100) }), result({ reqPerSec: rate(120) }))).toEqual({ reqPerSec: 'improved' })
  })

  test('a change within the run-to-run spread is noise', () => {
    expect(verdicts(result({ reqPerSec: rate(100) }, { details: { spread: { reqPerSec: 30 } } }), result({ reqPerSec: rate(75) }))).toEqual({ reqPerSec: '' })
  })

  test('refuses another machine or runtime, but not another commit', () => {
    const differences = (extra: Partial<BenchResult>): string[] => new ResultComparison(result({}), result({}, extra), 10).environmentDifferences()
    expect(differences({ environment: { ...environment, commit: 'bbb' } })).toEqual([])
    expect(differences({ environment: { ...environment, cpu: 'cpu b' } })).toEqual(['cpu is cpu b, baseline has cpu a'])
    expect(differences({ runtime: 'bun@1.5.0' })).toEqual(['runtime is bun@1.5.0, baseline has bun@1.4.0'])
    expect(differences({ environment: undefined })).toEqual(['the latest result does not say where it was measured'])
  })
})
