import { beforeAll, describe, expect, test } from 'bun:test'
import { NodeProbe } from '../../helpers/node-probe'
import { tempDir } from '../../helpers/temp-dir'

let bundle = ''
beforeAll(() => { bundle = NodeProbe.bundle('test/fixtures/node-probes/content-plugins.ts') })

describe('multipart and static on the runtime itself', () => {
  for (const [name, runtime, skip] of [['node', NodeProbe.node ?? 'node', NodeProbe.skip], ['bun', process.execPath, false]] as const) {
    test.skipIf(skip)(`no temporary file and no descriptor outlives its request (${name})`, async () => {
      expect(await NodeProbe.run<unknown>(runtime, bundle, { PROBE_DIR: tempDir('asterflow-content-') })).toEqual({
        echo: { status: 200, intact: true },
        afterEcho: 0,
        thrown: 500,
        afterThrow: 0,
        unknown: 404,
        afterUnknown: 0,
        tooLarge: 413,
        afterTooLarge: 0,
        afterAbort: { during: 1, after: 0 },
        setHeaders: [500],
        onSend: [500],
        openFiles: 0
      })
    }, 30_000)
  }
})
