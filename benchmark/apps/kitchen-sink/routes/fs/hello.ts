/**
 * File-system route loaded by `@asterflow/fs`: it declares no path, so the
 * plugin mounts it at `/fs/hello` (derived from this file's location).
 */
import { Method } from '../../../../../packages/router/src/index.ts'

export default new Method()
  .type(Method.GET)
  .handler(({ response }) => response.success({ from: 'fs' }))
