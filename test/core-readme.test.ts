import { expect, test } from 'bun:test'
import { symlinkSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { AsterFlow } from '../core/src/index'
import { tempDir } from './helpers/temp-dir'

const ROOT = join(import.meta.dir, '..')

test('the quick start of the asterflow README serves its route', async () => {
  const readme = await Bun.file(join(ROOT, 'core/README.md')).text()
  const snippet = /```ts\n([\s\S]*?)```/.exec(readme)![1]!
  expect(snippet).toContain('{ port: 3000 }')
  const source = snippet
    .replace('{ port: 3000 }', '{ port: 0 }')
    .replace('\'asterflow\'', `'${join(ROOT, 'core/src/index.ts')}'`)
    .replace('\'@asterflow/router\'', `'${join(ROOT, 'packages/router/src/index.ts')}'`)
  const dir = tempDir('asterflow-readme-')
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'))
  writeFileSync(join(dir, 'app.ts'), `${source}\nexport { app }\n`)
  const { app } = await import(join(dir, 'app.ts')) as { app: AsterFlow }
  try {
    const { port } = (app.driver.server as Server).address() as AddressInfo
    const post = (headers: Record<string, string>, body: string) => fetch(`http://localhost:${port}/users`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
    const created = await post({ authorization: 'token' }, '{"name":"Ada"}')
    expect(created.status).toBe(201)
    expect(await created.json()).toEqual({ message: 'User created', data: { id: 42, name: 'Ada' } })
    expect((await post({}, '{"name":"Ada"}')).status).toBe(401)
    expect((await post({ authorization: 'token' }, '{}')).status).toBe(422)
  } finally {
    await app.close({ force: true })
  }
})
