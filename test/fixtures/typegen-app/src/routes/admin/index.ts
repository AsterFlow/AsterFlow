import { Router } from '@asterflow/router'

// Router without a prefix: fs gives the `/admin` prefix from the file.
const admin = new Router()

admin.path('/stats').handler(({ response }) => response.success({ counts: {} as Record<string, number>, big: 1n }))
admin.path('/users/:uid').type('delete').handler(({ response }) => response.noContent())

export default admin

// `Router.type()` without a sub-path: the path is the file's.
admin.type('put').handler(({ response }) => response.status(202).send({ queued: 1 }))
