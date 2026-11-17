import type { CookieIssue } from '../types/cookie'

/**
 * Converte o erro de `schema.safeParse` (zod ou tsh) nos `details.issues` do 422.
 *
 * Diferente da conversão do core (que serializa o erro inteiro), aqui só saem
 * caminho e código: as mensagens do zod/tsh repetem o valor recebido
 * (`received: '...'`), e valor de cookie costuma ser token de sessão, que não
 * pode parar em logs, APM ou proxies (OWASP Logging Cheat Sheet).
 */
export class CookieValidation {
  static issues(error: unknown): CookieIssue[] {
    if (typeof error === 'object' && error !== null) {
      const { issues, code, path } = error as { issues?: unknown, code?: unknown, path?: unknown }
      // zod: `ZodError.issues[]` com `path` em array.
      if (Array.isArray(issues)) return issues.map((issue: { path?: unknown, code?: unknown } | null) => CookieValidation.#issue(issue?.path, issue?.code))
      // tsh: um `TshShapeError` com `path` em string (`a.b`).
      if (code !== undefined) return [CookieValidation.#issue(path, code)]
    }
    return [{ path: [], code: 'invalid' }]
  }

  static #issue(path: unknown, code: unknown): CookieIssue {
    const segments = Array.isArray(path)
      ? path.filter((segment): segment is string | number => typeof segment === 'string' || typeof segment === 'number')
      : typeof path === 'string' && path !== '' ? path.split('.') : []
    return { path: segments, code: typeof code === 'string' ? code : 'invalid' }
  }
}
