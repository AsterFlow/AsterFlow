import type { Responders } from '@asterflow/response'
import { Middleware } from '@asterflow/router'

/** Inferred middleware: both short-circuits enter the type. */
export const authMw = new Middleware({
  name: 'auth',
  onRun({ request, response, next }) {
    const token = request.getHeaders().authorization
    if (!token) return response.unauthorized({ error: 'MISSING_TOKEN' as const })
    if (token === 'banned') return response.forbidden({ error: 'BANNED' as const })
    return next({ user: { id: 1 } })
  }
})

/** Explicit generics: the type loses the status, the extractor refines it from the `onRun` AST. */
export const legacyMw = new Middleware<Responders, 'legacy', { tenant: string }>({
  name: 'legacy',
  onRun: ({ response, next }) => response.isHead() ? response.status(429).send({ retry: true }) : next({ tenant: 't1' })
})
