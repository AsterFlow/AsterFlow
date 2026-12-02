/**
 * Hot path of the session/cookie/csrf plugins (hotspot H11): cookie parse, signer unsign,
 * CSRF token verify and the session finalize of a request that never touched the session.
 */
import { bench, run, summary } from 'mitata'
import { CookieParser, CookieSigner } from '../../plugins/cookie/src/index.ts'
import { CsrfTokens } from '../../plugins/csrf/src/controllers/CsrfTokens.ts'
import { SessionManager } from '../../plugins/session/src/controllers/SessionManager.ts'
import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'

const SECRET = 'x'.repeat(32)
const signer = new CookieSigner(SECRET)
const signed = signer.sign('sid', 'abcdefghijklmnopqrstuvwxyz012345')
const header = `theme=dark; lang=en; sid=${signed}; _csrf=abc`
const token = CsrfTokens.sign(signer, '_csrf', 'session-id')
const request = { locals: {} } as unknown as AnyAsterRequest
const response = {} as AsterResponse

summary(() => {
  bench('CookieParser.parse (same header)', () => CookieParser.parse(header))
  bench('CookieSigner.unsign (same value)', () => signer.unsign('sid', signed))
  bench('CsrfTokens.verify (same token)', () => CsrfTokens.verify(signer, '_csrf', 'session-id', token))
  bench('SessionManager.finalize (untouched)', () => SessionManager.finalize(request, response))
})

await run()
