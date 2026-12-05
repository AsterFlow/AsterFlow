import { beforeAll, describe, expect, test } from 'bun:test'
import { NodeProbe } from '../../../helpers/node-probe'

let bundle = ''
beforeAll(() => { bundle = NodeProbe.bundle('test/fixtures/node-probes/multipart-limits.ts') })

describe('an upload over a limit with a file still open', () => {
  for (const [name, runtime, skip] of [['node', NodeProbe.node ?? 'node', NodeProbe.skip], ['bun', process.execPath, false]] as const) {
    test.skipIf(skip)(`is refused and the process goes on serving (${name})`, async () => {
      const result = await NodeProbe.run<Record<string, { refused: number[], after: number }>>(runtime, bundle)
      expect(Object.keys(result)).toHaveLength(name === 'bun' ? 16 : 8)
      for (const [upload, outcome] of Object.entries(result)) expect({ upload, ...outcome }).toEqual({ upload, refused: [413, 413, 413, 413], after: 200 })
    }, 60_000)
  }
})
